import { randomUUID } from 'node:crypto';
import type { MessageReader, MessageRow, MessagesStore } from '../db/messages';
import { ProviderError } from '../providers/errors';
import type { OpenedMailbox } from '../providers/gmail/session';
import type { DraftInput, EmailAddress, LabelInfo, ProviderMessage, ReadStateResult, SendInput } from '../types/provider';
import { DEMO_LABELS, DEMO_PERSONA } from './corpus';

/** google_id prefix of every demo account (and of the template they are copied from). */
export const DEMO_PREFIX = 'demo:';
export const DEMO_TEMPLATE_ID = 'demo:template';

export const isDemoUser = (user: { googleId: string }): boolean => user.googleId.startsWith(DEMO_PREFIX);

const SYSTEM_LABELS: Array<{ id: string; name: string }> = [
  { id: 'INBOX', name: 'Inbox' },
  { id: 'STARRED', name: 'Starred' },
  { id: 'SENT', name: 'Sent' },
  { id: 'DRAFT', name: 'Drafts' },
  { id: 'TRASH', name: 'Trash' },
];

type DemoStore = MessagesStore & MessageReader;

const toAddress = (email: string): EmailAddress => ({ name: null, email });

function compose(id: string, input: DraftInput, labels: string[], now: Date): ProviderMessage {
  const text = input.text ?? null;
  return {
    id,
    threadId: input.threadId ?? id,
    syncCursor: '0',
    from: DEMO_PERSONA,
    to: (input.to ?? []).map(toAddress),
    cc: (input.cc ?? []).map(toAddress),
    bcc: (input.bcc ?? []).map(toAddress),
    subject: input.subject ?? null,
    date: now.toISOString(),
    messageIdHeader: `<${id}@demo.invalid>`,
    inReplyTo: input.inReplyTo ?? null,
    text,
    html: input.html ?? null,
    snippet: (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
    labels,
    isRead: true,
    isStarred: false,
    receivedAt: now.toISOString(),
    sizeBytes: (text ?? '').length + 400,
    attachments: [],
  };
}

function rowToInput(row: MessageRow): SendInput {
  return {
    to: (row.to_address as EmailAddress[]).map((a) => a.email),
    cc: (row.cc as EmailAddress[]).map((a) => a.email),
    bcc: (row.bcc as EmailAddress[]).map((a) => a.email),
    subject: row.subject ?? '',
    ...(row.body_plain ? { text: row.body_plain } : {}),
    ...(row.body_html ? { html: row.body_html } : {}),
    ...(row.in_reply_to ? { threadId: row.thread_id, inReplyTo: row.in_reply_to } : {}),
  };
}

/**
 * A mailbox for a demo visitor, backed only by the stored copy. It never touches Gmail or any network: "sent" mail
 * is stored locally and goes nowhere, so a visitor can try every action safely.
 */
export function createDemoMailbox(userId: string, store: DemoStore, now: () => Date = () => new Date()): OpenedMailbox {
  const modify = async (ids: string[], add: string[], remove: string[]): Promise<ReadStateResult[]> => {
    const out: ReadStateResult[] = [];
    for (const id of ids) {
      const row = await store.getMessageRow(userId, id);
      if (!row) throw new ProviderError('invalid_request', `unknown message ${id}`);
      const labels = [...new Set([...row.label_ids.filter((l) => !remove.includes(l)), ...add])];
      const updated = await store.updateLabels(userId, id, labels);
      out.push({ id, labels: updated?.label_ids ?? labels, isRead: !(updated?.label_ids ?? labels).includes('UNREAD') });
    }
    return out;
  };

  return {
    flushTokenWrites: async () => undefined,
    listMessages: async () => ({ items: [], nextCursor: null }),
    getMessage: async (id) => {
      throw new ProviderError('not_found', `message ${id} is not available in the demo`);
    },
    getAttachment: async () => {
      throw new ProviderError('not_found', 'attachments are not available in the demo');
    },
    getSyncCursor: async () => '0',
    listChanges: async () => ({ added: [], changed: [], deleted: [], nextSyncCursor: '0' }),
    watchChanges: async () => ({ expiresAt: new Date(now().getTime() + 7 * 86_400_000).toISOString(), syncCursor: '0' }),
    sendMessage: async (input) => compose(`demo-sent-${randomUUID()}`, input, ['SENT'], now()),
    setReadState: (ids, read) => modify(ids, read ? [] : ['UNREAD'], read ? ['UNREAD'] : []),
    modifyLabels: (ids, change) => modify(ids, change.add ?? [], change.remove ?? []),
    createDraft: async (input) => ({ draftId: `demo-draft-${randomUUID()}`, message: compose(`demo-dm-${randomUUID()}`, input, ['DRAFT'], now()) }),
    updateDraft: async (draftId, input) => ({ draftId, message: compose(`demo-dm-${randomUUID()}`, input, ['DRAFT'], now()) }),
    deleteDraft: async () => undefined,
    sendDraft: async (draftId) => {
      const row = await store.getDraftRow(userId, draftId);
      if (!row) throw new ProviderError('not_found', 'no draft with this id');
      return compose(`demo-sent-${randomUUID()}`, rowToInput(row), ['SENT'], now());
    },
    listLabels: async (): Promise<LabelInfo[]> => {
      const rows = await store.listMessages(userId, { limit: 1000 });
      const info = (id: string, name: string, kind: 'system' | 'user'): LabelInfo => {
        const have = rows.filter((r) => r.label_ids.includes(id));
        const unread = have.filter((r) => !r.is_read);
        return {
          id,
          name,
          kind,
          messagesTotal: have.length,
          messagesUnread: unread.length,
          threadsTotal: new Set(have.map((r) => r.thread_id)).size,
          threadsUnread: new Set(unread.map((r) => r.thread_id)).size,
        };
      };
      return [...SYSTEM_LABELS.map((l) => info(l.id, l.name, 'system')), ...DEMO_LABELS.map((l) => info(l.id, l.name, 'user'))];
    },
  };
}
