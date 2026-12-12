import { ProviderError } from '../errors';
import { mapGoogleError } from './map-error';

/** The slice of the Gmail API that attachment downloads use. */
export interface GmailAttachmentsApi {
  users: {
    messages: {
      attachments: {
        get(params: { userId: string; messageId: string; id: string }): Promise<{ data: { data?: string | null; size?: number | null } }>;
      };
    };
  };
}

/** Downloads one attachment (users.messages.attachments.get); Gmail returns it base64url encoded. */
export async function getGmailAttachment(api: GmailAttachmentsApi, messageId: string, attachmentId: string): Promise<Buffer> {
  try {
    const { data } = await api.users.messages.attachments.get({ userId: 'me', messageId, id: attachmentId });
    if (typeof data.data !== 'string') throw new ProviderError('upstream', 'attachment response had no data');
    return Buffer.from(data.data, 'base64url');
  } catch (err) {
    throw mapGoogleError(err);
  }
}
