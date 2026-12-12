import type { App } from '../app';
import { withMailbox } from '../app';
import { ApiError } from '../http/envelope';
import { rowToApi } from '../http/message';
import { queryValue, type Handler, type HttpRequest } from '../http/types';
import { withAuth } from '../middleware/auth';
import { ProviderError } from '../providers/errors';
import type { LabelChange } from '../types/provider';
import { requireUser } from './messages';

const SAFE_LABEL_ID = /^[A-Za-z0-9_\-. /]{1,100}$/;

function messageId(req: HttpRequest): string {
  const id = queryValue(req, 'id');
  if (!id) throw new ApiError('VALIDATION_FAILED', 'The message id is missing.', { fields: { id: 'is required' } });
  return id;
}

/** GET /api/v1/messages/:id: one stored message. */
export function getMessageHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const id = messageId(req);
      const user = await requireUser(app, userId);
      const row = await app.messages.getMessageRow(user.id, id);
      if (!row) throw new ApiError('NOT_FOUND', 'No message with this id was found.');
      return { status: 200, body: { message: rowToApi(row) } };
    },
    () => getApp().now(),
  );
}

const PATCH_FLAGS = ['read', 'starred', 'archived', 'trashed'] as const;
type PatchFlag = (typeof PATCH_FLAGS)[number];

/**
 * Turns the PATCH flags into one label change. Flags apply in the order read, starred, archived, trashed,
 * so a later flag wins when two touch the same label (archived:false with trashed:true leaves the message in the trash).
 */
export function labelChangeForFlags(flags: Partial<Record<PatchFlag, boolean>>): LabelChange {
  const ops = new Map<string, 'add' | 'remove'>();
  const set = (label: string, on: boolean): void => {
    ops.set(label, on ? 'add' : 'remove');
  };
  if (flags.read !== undefined) set('UNREAD', !flags.read);
  if (flags.starred !== undefined) set('STARRED', flags.starred);
  if (flags.archived !== undefined) set('INBOX', !flags.archived);
  if (flags.trashed !== undefined) {
    set('TRASH', flags.trashed);
    if (flags.trashed) set('INBOX', false);
    else if (flags.archived !== true) set('INBOX', true);
  }
  const add: string[] = [];
  const remove: string[] = [];
  for (const [label, op] of ops) (op === 'add' ? add : remove).push(label);
  return { add, remove };
}

/** PATCH /api/v1/messages/:id: any combination of read, starred, archived, trashed (booleans). */
export function patchMessageHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const id = messageId(req);
      const body = req.body;
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw new ApiError('VALIDATION_FAILED', 'The request body must be a JSON object.', { fields: { body: 'must be a JSON object' } });
      }
      const flags: Partial<Record<PatchFlag, boolean>> = {};
      const fields: Record<string, string> = {};
      for (const flag of PATCH_FLAGS) {
        const value = (body as Record<string, unknown>)[flag];
        if (value === undefined) continue;
        if (typeof value !== 'boolean') fields[flag] = 'must be a boolean';
        else flags[flag] = value;
      }
      if (Object.keys(fields).length === 0 && Object.keys(flags).length === 0) {
        fields.body = `at least one of ${PATCH_FLAGS.join(', ')} is required`;
      }
      if (Object.keys(fields).length > 0) throw new ApiError('VALIDATION_FAILED', 'The request failed validation.', { fields });

      const user = await requireUser(app, userId);
      if (!(await app.messages.getMessageRow(user.id, id))) throw new ApiError('NOT_FOUND', 'No message with this id was found.');
      const [result] = await withMailbox(app, user, (mailbox) => mailbox.modifyLabels([id], labelChangeForFlags(flags)));
      if (!result) throw new ProviderError('upstream', 'Gmail returned no result for the message');
      const updated = await app.messages.updateLabels(user.id, id, result.labels);
      if (!updated) throw new ApiError('NOT_FOUND', 'No message with this id was found.');
      return { status: 200, body: { message: rowToApi(updated) } };
    },
    () => getApp().now(),
  );
}

/** POST (add) and DELETE (remove) /api/v1/messages/:id/labels with body { labelId }. */
function labelHandler(add: boolean): (getApp: () => App) => Handler {
  return (getApp) =>
    withAuth(
      () => getApp().config.jwtSecret,
      async (req, { userId }) => {
        const app = getApp();
        const id = messageId(req);
        const labelId = (req.body as { labelId?: unknown } | null | undefined)?.labelId;
        if (typeof labelId !== 'string' || !SAFE_LABEL_ID.test(labelId)) {
          throw new ApiError('VALIDATION_FAILED', 'The request failed validation.', { fields: { labelId: 'must be a label id of 1 to 100 characters' } });
        }
        const user = await requireUser(app, userId);
        if (!(await app.messages.getMessageRow(user.id, id))) throw new ApiError('NOT_FOUND', 'No message with this id was found.');
        let results;
        try {
          results = await withMailbox(app, user, (mailbox) => mailbox.modifyLabels([id], add ? { add: [labelId] } : { remove: [labelId] }));
        } catch (err) {
          if (err instanceof ProviderError && err.kind === 'invalid_request') {
            throw new ApiError('VALIDATION_FAILED', 'The request failed validation.', { fields: { labelId: 'is not a label of this mailbox' } });
          }
          throw err;
        }
        const [result] = results;
        if (!result) throw new ProviderError('upstream', 'Gmail returned no result for the message');
        const updated = await app.messages.updateLabels(user.id, id, result.labels);
        if (!updated) throw new ApiError('NOT_FOUND', 'No message with this id was found.');
        return { status: 200, body: { message: rowToApi(updated) } };
      },
      () => getApp().now(),
    );
}

export const addLabelHandler = labelHandler(true);
export const removeLabelHandler = labelHandler(false);
