import type { Embedder } from './embedder';
import type { MemoryStore } from './store';
import { chunkText, messageText } from './chunk';
import type { MessageRow } from '../db/messages';
import type { UsersStore } from '../db/users';

export interface MemoryDeps {
  memory: MemoryStore;
  embedder: Embedder;
}

/** Messages in an index run: bounds the function's work on a single sync. */
export const MAX_INDEX_BATCH = 40;

/**
 * Embeds the messages that have no chunks yet (drafts and already-indexed messages are skipped).
 * Returns how many were indexed. Throws on embedder/store failures; callers in background paths log and move on.
 */
export async function indexMessages(deps: MemoryDeps, userId: string, rows: MessageRow[]): Promise<number> {
  const candidates = rows.filter((r) => r.draft_id === null && !r.label_ids.some((l) => l === 'DRAFT' || l === 'SPAM' || l === 'TRASH')).slice(0, MAX_INDEX_BATCH);
  const done = await deps.memory.indexedIds(userId, candidates.map((r) => r.gmail_id));
  const todo = candidates.filter((r) => !done.has(r.gmail_id));
  const pieces = todo.map((row) => ({ row, chunks: chunkText(messageText(row)) })).filter((p) => p.chunks.length > 0);
  if (pieces.length === 0) return 0;
  const vectors = await deps.embedder.embed(pieces.flatMap((p) => p.chunks.map((c) => c.content)));
  let offset = 0;
  for (const { row, chunks } of pieces) {
    await deps.memory.saveChunks(
      userId,
      row.gmail_id,
      chunks.map((c, i) => ({ index: c.index, content: c.content, embedding: vectors[offset + i] })),
    );
    offset += chunks.length;
  }
  return pieces.length;
}

/** Whether this user has opted in; indexing never runs for anyone who has not. */
export async function isAiEnabled(users: Pick<UsersStore, 'findUserById'>, userId: string): Promise<boolean> {
  return (await users.findUserById(userId))?.aiEnabled === true;
}
