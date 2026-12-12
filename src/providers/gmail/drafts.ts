import { ProviderError, SENT_BUT_UNREADABLE } from '../errors';
import type { DraftInput, DraftResult, ProviderMessage } from '../../types/provider';
import { mapGoogleError } from './map-error';
import { normalizeGmailMessage, type GmailMessage } from './messages';
import { buildRawMessage } from './mime';

interface DraftResource {
  id?: string | null;
  message?: { id?: string | null; threadId?: string | null } | null;
}

/** The slice of the Gmail API that drafts use. */
export interface GmailDraftsApi {
  users: {
    drafts: {
      create(params: { userId: string; requestBody: { message: { raw: string; threadId?: string } } }): Promise<{ data: DraftResource }>;
      update(params: { userId: string; id: string; requestBody: { id: string; message: { raw: string; threadId?: string } } }): Promise<{ data: DraftResource }>;
      delete(params: { userId: string; id: string }): Promise<unknown>;
      send(params: { userId: string; requestBody: { id: string } }): Promise<{ data: { id?: string | null; threadId?: string | null } }>;
    };
    messages: {
      get(params: { userId: string; id: string; format: 'full' }): Promise<{ data: GmailMessage }>;
    };
  };
}

function messageBody(input: DraftInput): { raw: string; threadId?: string } {
  return { raw: buildRawMessage(input), ...(input.threadId ? { threadId: input.threadId } : {}) };
}

async function readBack(api: GmailDraftsApi, draft: DraftResource): Promise<DraftResult> {
  const draftId = draft.id;
  const messageId = draft.message?.id;
  if (!draftId || !messageId) throw new ProviderError('upstream', 'draft response had no draft or message id');
  const { data } = await api.users.messages.get({ userId: 'me', id: messageId, format: 'full' });
  return { draftId, message: normalizeGmailMessage(data) };
}

/** Creates a draft (users.drafts.create) and returns it as a stored-form message. */
export async function createGmailDraft(api: GmailDraftsApi, input: DraftInput): Promise<DraftResult> {
  try {
    const { data } = await api.users.drafts.create({ userId: 'me', requestBody: { message: messageBody(input) } });
    return await readBack(api, data);
  } catch (err) {
    throw threadAware(mapGoogleError(err), input, err);
  }
}

/** Replaces a draft's content (users.drafts.update). The draft keeps its id; its message gets a new one. */
export async function updateGmailDraft(api: GmailDraftsApi, draftId: string, input: DraftInput): Promise<DraftResult> {
  try {
    const { data } = await api.users.drafts.update({ userId: 'me', id: draftId, requestBody: { id: draftId, message: messageBody(input) } });
    return await readBack(api, data);
  } catch (err) {
    throw threadAware(mapGoogleError(err), input, err);
  }
}

export async function deleteGmailDraft(api: GmailDraftsApi, draftId: string): Promise<void> {
  try {
    await api.users.drafts.delete({ userId: 'me', id: draftId });
  } catch (err) {
    throw mapGoogleError(err);
  }
}

/** Sends a saved draft (users.drafts.send), then reads the sent message back. Not idempotent: nothing retries. */
export async function sendGmailDraft(api: GmailDraftsApi, draftId: string): Promise<ProviderMessage> {
  let sentId: string;
  try {
    const { data } = await api.users.drafts.send({ userId: 'me', requestBody: { id: draftId } });
    if (!data.id) throw new ProviderError('upstream', 'send response had no message id');
    sentId = data.id;
  } catch (err) {
    throw mapGoogleError(err);
  }
  try {
    const { data } = await api.users.messages.get({ userId: 'me', id: sentId, format: 'full' });
    return normalizeGmailMessage(data);
  } catch (err) {
    throw new ProviderError('upstream', `message ${sentId} ${SENT_BUT_UNREADABLE}; do not retry the send. ${mapGoogleError(err).message}`, { cause: err });
  }
}

/** Gmail answers 400 or 404 when the thread a draft points at is not in the mailbox. */
function threadAware(mapped: ProviderError, input: DraftInput, cause: unknown): ProviderError {
  if (input.threadId && mapped.kind === 'invalid_request') {
    return new ProviderError('not_found', 'the thread was not found for this account', { cause });
  }
  return mapped;
}
