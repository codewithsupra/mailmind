import type { MessageReader, MessagesStore } from '../db/messages';
import { toMessageRow } from '../db/messages';
import type { UsersStore } from '../db/users';
import type { Embedder } from './embedder';
import { indexMessages, isAiEnabled } from './ingest';
import type { MemoryStore } from './store';

interface IndexingDeps {
  users: Pick<UsersStore, 'findUserById'>;
  memory: MemoryStore;
  embedder: Embedder;
  background(work: Promise<unknown>): void;
  log(message: string, detail?: unknown): void;
}

/**
 * Wraps the messages store so every synced message of an opted-in user is embedded after the write, in the
 * background. A failure only logs: the mail is already stored, and the next sync or backfill retries.
 */
export function withIndexing(inner: MessagesStore & MessageReader, deps: IndexingDeps): MessagesStore & MessageReader {
  return {
    listMessages: (u, f) => inner.listMessages(u, f),
    getMessageRow: (u, id) => inner.getMessageRow(u, id),
    listDrafts: (u, l) => inner.listDrafts(u, l),
    getDraftRow: (u, d) => inner.getDraftRow(u, d),
    setDraftId: (u, id, d) => inner.setDraftId(u, id, d),
    listThread: (u, t) => inner.listThread(u, t),
    updateLabels: (u, id, l) => inner.updateLabels(u, id, l),
    deleteMessages: (u, ids) => inner.deleteMessages(u, ids),
    async upsertMessages(userId, messages) {
      const written = await inner.upsertMessages(userId, messages);
      if (messages.length > 0) {
        deps.background(
          (async () => {
            if (!(await isAiEnabled(deps.users, userId))) return;
            await indexMessages(deps, userId, messages.map((m) => ({ ...toMessageRow(userId, m), draft_id: null })));
          })().catch((err: unknown) => deps.log('indexing failed', err instanceof Error ? err.message : err)),
        );
      }
      return written;
    },
  };
}
