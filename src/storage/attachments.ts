import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabase } from '../db/client';
import type { OutgoingAttachment } from '../types/provider';

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const BUCKET = 'attachments';
const UPLOAD_TTL_SECONDS = 7200; // Supabase signed upload URLs live for two hours

export interface UploadTicket {
  attachmentId: string;
  /** PUT the raw file bytes here, with the file's Content-Type. */
  uploadUrl: string;
  expiresInSeconds: number;
}

/** An attachment id the user never uploaded, or whose file was never put. */
export class AttachmentMissingError extends Error {
  constructor(readonly attachmentId: string) {
    super(`no uploaded file for attachment ${attachmentId}`);
    this.name = 'AttachmentMissingError';
  }
}

/** Outgoing attachments: the client uploads straight to storage, the server reads the file back when sending. */
export interface AttachmentStore {
  createUpload(userId: string, file: { filename: string }): Promise<UploadTicket>;
  /** Reads uploaded files for this user only. Throws AttachmentMissingError for an unknown id. */
  load(userId: string, attachmentIds: string[]): Promise<OutgoingAttachment[]>;
}

/** Keeps a filename safe as a storage path segment and a MIME parameter. */
export function safeFilename(name: string): string {
  const cleaned = [...name]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 || '/\\"'.includes(ch) ? '_' : ch))
    .join('')
    .trim()
    .slice(0, 200);
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'file' : cleaned;
}

export function createSupabaseAttachmentStore(client: SupabaseClient = getSupabase()): AttachmentStore {
  let bucketReady = false;
  async function ensureBucket(): Promise<void> {
    if (bucketReady) return;
    const { error } = await client.storage.createBucket(BUCKET, { public: false, fileSizeLimit: MAX_ATTACHMENT_BYTES });
    if (error && !/already exists|duplicate/i.test(error.message)) throw new Error(`attachments bucket: ${error.message}`);
    bucketReady = true;
  }

  return {
    async createUpload(userId, file) {
      await ensureBucket();
      const attachmentId = randomUUID();
      const path = `${userId}/${attachmentId}/${safeFilename(file.filename)}`;
      const { data, error } = await client.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error || !data) throw new Error(`attachments.createUpload failed: ${error?.message ?? 'no url'}`);
      return { attachmentId, uploadUrl: data.signedUrl, expiresInSeconds: UPLOAD_TTL_SECONDS };
    },

    async load(userId, attachmentIds) {
      await ensureBucket();
      const out: OutgoingAttachment[] = [];
      for (const attachmentId of attachmentIds) {
        // The user id is part of the folder, so one user can never read another's upload.
        const folder = `${userId}/${attachmentId}`;
        const { data: files, error: listError } = await client.storage.from(BUCKET).list(folder, { limit: 1 });
        if (listError) throw new Error(`attachments.load failed: ${listError.message}`);
        const file = files?.[0];
        if (!file) throw new AttachmentMissingError(attachmentId);
        const { data: blob, error } = await client.storage.from(BUCKET).download(`${folder}/${file.name}`);
        if (error || !blob) throw new Error(`attachments.load failed: ${error?.message ?? 'no data'}`);
        out.push({ filename: file.name, mimeType: blob.type || 'application/octet-stream', data: Buffer.from(await blob.arrayBuffer()) });
      }
      return out;
    },
  };
}
