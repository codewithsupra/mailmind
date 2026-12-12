import type { App } from '../app';
import { withMailbox } from '../app';
import { ApiError } from '../http/envelope';
import { providerMessageToApi, rowToApi } from '../http/message';
import { queryValue, type Handler, type HttpRequest } from '../http/types';
import { withAuth } from '../middleware/auth';
import { ProviderError } from '../providers/errors';
import { validateDraftInput, validateDraftSendable } from '../send';
import type { DraftInput, EmailAddress } from '../types/provider';
import { resolveAttachmentIds } from './attachments';
import { requireUser } from './messages';

const DRAFT_FIELDS = ['to', 'cc', 'bcc', 'subject', 'text', 'html', 'threadId', 'inReplyTo'] as const;

function draftId(req: HttpRequest): string {
  const id = queryValue(req, 'id');
  if (!id) throw new ApiError('VALIDATION_FAILED', 'The draft id is missing.', { fields: { id: 'is required' } });
  return id;
}

function bodyInput(req: HttpRequest): DraftInput {
  if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
    throw new ApiError('VALIDATION_FAILED', 'The request body must be a JSON object.', { fields: { body: 'must be a JSON object' } });
  }
  const input: Record<string, unknown> = {};
  for (const key of DRAFT_FIELDS) {
    const value = (req.body as Record<string, unknown>)[key];
    if (value !== undefined) input[key] = value;
  }
  return input as DraftInput;
}

const emails = (list: unknown): string[] => (list as EmailAddress[]).map((a) => a.email);

/** POST /api/v1/drafts: saves a new draft in Gmail and stores it. Every field is optional. */
export function createDraftHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const input = bodyInput(req);
      validateDraftInput(input);
      const user = await requireUser(app, userId);
      const attachments = await resolveAttachmentIds(app, user.id, (req.body as Record<string, unknown>).attachmentIds);
      if (attachments) input.attachments = attachments;
      const { draftId: id, message } = await withMailbox(app, user, (mailbox) => mailbox.createDraft(input));
      await app.messages.upsertMessages(user.id, [message]);
      await app.messages.setDraftId(user.id, message.id, id);
      const row = await app.messages.getMessageRow(user.id, message.id);
      return { status: 201, body: { draft: { draftId: id, message: row ? rowToApi(row) : providerMessageToApi(message) } } };
    },
    () => getApp().now(),
  );
}

/** PATCH /api/v1/drafts/:id: changes the fields given and keeps the rest; the draft's message id changes. */
export function updateDraftHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const id = draftId(req);
      const patch = bodyInput(req);
      const user = await requireUser(app, userId);
      const stored = await app.messages.getDraftRow(user.id, id);
      if (!stored) throw new ApiError('NOT_FOUND', 'No draft with this id was found.');

      const merged: DraftInput = {
        to: emails(stored.to_address),
        cc: emails(stored.cc),
        bcc: emails(stored.bcc),
        ...(stored.subject !== null ? { subject: stored.subject } : {}),
        ...(stored.body_plain !== null ? { text: stored.body_plain } : {}),
        ...(stored.body_html !== null ? { html: stored.body_html } : {}),
        ...(stored.in_reply_to ? { threadId: stored.thread_id, inReplyTo: stored.in_reply_to } : {}),
        ...patch,
      };
      validateDraftInput(merged);
      // Updating replaces the whole Gmail message, so attachments must be carried over. New ids replace them;
      // otherwise the ones already on the draft are read back from Gmail.
      const uploaded = await resolveAttachmentIds(app, user.id, (req.body as Record<string, unknown>).attachmentIds);
      if (uploaded) merged.attachments = uploaded;
      else if (stored.attachments.length > 0) {
        merged.attachments = await withMailbox(app, user, async (mailbox) =>
          Promise.all(
            stored.attachments.map(async (a) => ({ filename: a.filename, mimeType: a.mimeType, data: await mailbox.getAttachment(stored.gmail_id, a.id) })),
          ),
        );
      }

      let result;
      try {
        result = await withMailbox(app, user, (mailbox) => mailbox.updateDraft(id, merged));
      } catch (err) {
        // The draft was deleted in Gmail itself: forget the stale stored copy.
        if (err instanceof ProviderError && err.kind === 'not_found') await app.messages.deleteMessages(user.id, [stored.gmail_id]);
        throw err;
      }
      await app.messages.deleteMessages(user.id, [stored.gmail_id]);
      await app.messages.upsertMessages(user.id, [result.message]);
      await app.messages.setDraftId(user.id, result.message.id, result.draftId);
      const row = await app.messages.getMessageRow(user.id, result.message.id);
      return { status: 200, body: { draft: { draftId: result.draftId, message: row ? rowToApi(row) : providerMessageToApi(result.message) } } };
    },
    () => getApp().now(),
  );
}

/** DELETE /api/v1/drafts/:id: deletes the Gmail draft and the stored copy. */
export function deleteDraftHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const id = draftId(req);
      const user = await requireUser(app, userId);
      const stored = await app.messages.getDraftRow(user.id, id);
      if (!stored) throw new ApiError('NOT_FOUND', 'No draft with this id was found.');
      try {
        await withMailbox(app, user, (mailbox) => mailbox.deleteDraft(id));
      } catch (err) {
        // Already gone in Gmail: the goal (no draft) is met, so only the stored copy needs clearing.
        if (!(err instanceof ProviderError && err.kind === 'not_found')) throw err;
      }
      await app.messages.deleteMessages(user.id, [stored.gmail_id]);
      return { status: 204 };
    },
    () => getApp().now(),
  );
}

/** POST /api/v1/drafts/:id/send: sends the saved draft; it needs a recipient and a body. */
export function sendDraftHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const id = draftId(req);
      const user = await requireUser(app, userId);
      const stored = await app.messages.getDraftRow(user.id, id);
      if (!stored) throw new ApiError('NOT_FOUND', 'No draft with this id was found.');
      validateDraftSendable({ to: stored.to_address, text: stored.body_plain, html: stored.body_html });

      const sent = await withMailbox(app, user, (mailbox) => mailbox.sendDraft(id));
      try {
        await app.messages.deleteMessages(user.id, [stored.gmail_id]);
        await app.messages.upsertMessages(user.id, [sent]);
      } catch (err) {
        // The message is sent; a failed local write must not look like a failed send. The next sync repairs the copy.
        app.log('draft sent but the stored copy could not be updated', err instanceof Error ? err.message : err);
      }
      return { status: 200, body: { message: providerMessageToApi(sent) } };
    },
    () => getApp().now(),
  );
}
