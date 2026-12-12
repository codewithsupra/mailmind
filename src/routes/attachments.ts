import type { App } from '../app';
import { withMailbox } from '../app';
import { isDemoUser } from '../demo/mailbox';
import { ApiError } from '../http/envelope';
import { queryValue, type Handler } from '../http/types';
import { withAuth } from '../middleware/auth';
import { AttachmentMissingError, MAX_ATTACHMENT_BYTES, safeFilename } from '../storage/attachments';
import type { OutgoingAttachment } from '../types/provider';
import { requireUser } from './messages';

/** Gmail takes 25 MB per message after base64 inflation (about 4/3), so cap the raw files below that. */
export const MAX_OUTGOING_BYTES = 18 * 1024 * 1024;
export const MAX_OUTGOING_FILES = 10;
/** Vercel functions answer at most 4.5 MB; leave room for headers. */
export const MAX_DOWNLOAD_BYTES = 4 * 1000 * 1000;

/** Validates `attachmentIds` from a send or draft body and reads the uploaded files. Returns [] when absent. */
export async function resolveAttachmentIds(app: App, userId: string, value: unknown): Promise<OutgoingAttachment[] | undefined> {
  if (value === undefined) return undefined;
  const bad = (message: string): ApiError => new ApiError('VALIDATION_FAILED', 'The request failed validation.', { fields: { attachmentIds: message } });
  if (!Array.isArray(value)) throw bad('must be an array of attachment ids');
  if (value.length > MAX_OUTGOING_FILES) throw bad(`at most ${MAX_OUTGOING_FILES} attachments`);
  if (value.some((id) => typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id))) throw bad('must contain only attachment ids');
  if (new Set(value).size !== value.length) throw bad('must not contain duplicates');
  try {
    const files = await app.attachments.load(userId, value as string[]);
    if (files.reduce((sum, f) => sum + f.data.length, 0) > MAX_OUTGOING_BYTES) throw bad('attachments total more than 18 MB');
    return files;
  } catch (err) {
    if (err instanceof AttachmentMissingError) throw bad(`unknown attachment ${err.attachmentId}`);
    throw err;
  }
}

/** POST /api/v1/attachments: returns a signed URL the client PUTs the file to, and the id to send with the message. */
export function createUploadHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const body = req.body as { filename?: unknown; sizeBytes?: unknown } | null | undefined;
      const fields: Record<string, string> = {};
      if (typeof body?.filename !== 'string' || body.filename.trim() === '' || body.filename.length > 255) fields.filename = 'must be 1 to 255 characters';
      if (typeof body?.sizeBytes !== 'number' || !Number.isInteger(body.sizeBytes) || body.sizeBytes < 1) fields.sizeBytes = 'must be a positive integer';
      else if (body.sizeBytes > MAX_ATTACHMENT_BYTES) throw new ApiError('ATTACHMENT_TOO_LARGE', 'Attachments can be at most 25 MB.');
      if (Object.keys(fields).length > 0) throw new ApiError('VALIDATION_FAILED', 'The request failed validation.', { fields });

      const user = await requireUser(app, userId);
      if (isDemoUser(user)) throw new ApiError('DEMO_RESTRICTED', 'File uploads are turned off in the demo mailbox.');
      const ticket = await app.attachments.createUpload(user.id, { filename: safeFilename(body?.filename as string) });
      return { status: 201, body: ticket };
    },
    () => getApp().now(),
  );
}

/** GET /api/v1/messages/:id/attachments/:attachmentId: the file's bytes, for attachments up to 4 MB. */
export function downloadAttachmentHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const id = queryValue(req, 'id');
      const attachmentId = queryValue(req, 'attachmentId');
      if (!id || !attachmentId) throw new ApiError('VALIDATION_FAILED', 'The message or attachment id is missing.');
      const user = await requireUser(app, userId);
      const row = await app.messages.getMessageRow(user.id, id);
      const info = row?.attachments.find((a) => a.id === attachmentId);
      if (!row || !info) throw new ApiError('NOT_FOUND', 'No attachment with this id was found.');
      if (info.sizeBytes > MAX_DOWNLOAD_BYTES) {
        throw new ApiError('ATTACHMENT_TOO_LARGE', 'This attachment is too large to download through the API (4 MB limit).', { sizeBytes: info.sizeBytes, maxBytes: MAX_DOWNLOAD_BYTES });
      }
      const data = await withMailbox(app, user, (mailbox) => mailbox.getAttachment(id, attachmentId));
      if (data.length > MAX_DOWNLOAD_BYTES) {
        throw new ApiError('ATTACHMENT_TOO_LARGE', 'This attachment is too large to download through the API (4 MB limit).', { sizeBytes: data.length, maxBytes: MAX_DOWNLOAD_BYTES });
      }
      const ascii = info.filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
      return {
        status: 200,
        bytes: data,
        headers: {
          'Content-Type': info.mimeType,
          'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(info.filename)}`,
          'Content-Length': String(data.length),
          // A file from someone else's mail must never be sniffed or rendered as a page of ours.
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Cache-Control': 'private, no-store',
        },
      };
    },
    () => getApp().now(),
  );
}
