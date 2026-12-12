import type { LabelInfo } from '../../types/provider';
import { mapGoogleError } from './map-error';

/** The slice of the Gmail API that the label catalogue uses. */
export interface GmailLabelsApi {
  users: {
    labels: {
      list(params: { userId: string }): Promise<{ data: { labels?: Array<{ id?: string | null; name?: string | null; type?: string | null }> | null } }>;
      get(params: { userId: string; id: string }): Promise<{
        data: {
          id?: string | null;
          name?: string | null;
          type?: string | null;
          messagesTotal?: number | null;
          messagesUnread?: number | null;
          threadsTotal?: number | null;
          threadsUnread?: number | null;
        };
      }>;
    };
  };
}

/** System labels worth showing in a mail client; Gmail's CATEGORY_* and CHAT labels are hidden. */
const SYSTEM_LABELS = ['INBOX', 'STARRED', 'IMPORTANT', 'SENT', 'DRAFT', 'SPAM', 'TRASH', 'UNREAD'];
const MAX_LABELS = 60;
const CONCURRENCY = 10;

/** Lists the label catalogue with live counts (labels.list for the ids, labels.get for each count). */
export async function listGmailLabels(api: GmailLabelsApi): Promise<LabelInfo[]> {
  try {
    const { data } = await api.users.labels.list({ userId: 'me' });
    const wanted = (data.labels ?? [])
      .filter((l): l is { id: string; name?: string | null; type?: string | null } => typeof l.id === 'string')
      .filter((l) => l.type === 'user' || SYSTEM_LABELS.includes(l.id))
      .slice(0, MAX_LABELS);

    const out: LabelInfo[] = [];
    for (let i = 0; i < wanted.length; i += CONCURRENCY) {
      const batch = await Promise.all(
        wanted.slice(i, i + CONCURRENCY).map(async (label): Promise<LabelInfo> => {
          const { data: detail } = await api.users.labels.get({ userId: 'me', id: label.id });
          return {
            id: label.id,
            name: detail.name ?? label.name ?? label.id,
            kind: label.type === 'user' ? 'user' : 'system',
            messagesTotal: detail.messagesTotal ?? 0,
            messagesUnread: detail.messagesUnread ?? 0,
            threadsTotal: detail.threadsTotal ?? 0,
            threadsUnread: detail.threadsUnread ?? 0,
          };
        }),
      );
      out.push(...batch);
    }
    // System labels first in a stable order, then the user's own labels alphabetically.
    return out.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'system' ? -1 : 1;
      if (a.kind === 'system') return SYSTEM_LABELS.indexOf(a.id) - SYSTEM_LABELS.indexOf(b.id);
      return a.name.localeCompare(b.name);
    });
  } catch (err) {
    throw mapGoogleError(err);
  }
}
