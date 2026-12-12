import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabase } from '../db/client';

export interface ChunkInput {
  index: number;
  content: string;
  embedding: number[];
}

export interface MatchHit {
  gmailId: string;
  content: string;
  score: number;
}

/** Vector storage and lookup; every call is scoped to one user. */
export interface MemoryStore {
  /** Which of these messages already have chunks. */
  indexedIds(userId: string, ids: string[]): Promise<Set<string>>;
  /** Replaces all chunks of a message. */
  saveChunks(userId: string, gmailId: string, chunks: ChunkInput[]): Promise<void>;
  /** Removes every chunk of a user (AI switched off). */
  deleteAll(userId: string): Promise<void>;
  /** The best chunk of each of the closest messages, highest score first. */
  match(userId: string, embedding: number[], limit: number): Promise<MatchHit[]>;
  /** Messages similar to a stored one, excluding itself; empty when it is not indexed. */
  related(userId: string, gmailId: string, limit: number): Promise<MatchHit[]>;
}

const vectorLiteral = (v: number[]): string => `[${v.join(',')}]`;

interface HitRow {
  gmail_id: string;
  content: string;
  score: number;
}
const toHits = (rows: unknown): MatchHit[] =>
  ((rows ?? []) as HitRow[]).map((r) => ({ gmailId: r.gmail_id, content: r.content, score: r.score })).sort((a, b) => b.score - a.score);

export function createSupabaseMemoryStore(client: SupabaseClient = getSupabase()): MemoryStore {
  return {
    async indexedIds(userId, ids) {
      if (ids.length === 0) return new Set();
      const { data, error } = await client.from('message_chunks').select('gmail_id').eq('user_id', userId).in('gmail_id', ids);
      if (error) throw new Error(`memory.indexedIds failed: ${error.message}`);
      return new Set(((data ?? []) as Array<{ gmail_id: string }>).map((r) => r.gmail_id));
    },

    async saveChunks(userId, gmailId, chunks) {
      const del = await client.from('message_chunks').delete().eq('user_id', userId).eq('gmail_id', gmailId);
      if (del.error) throw new Error(`memory.saveChunks failed: ${del.error.message}`);
      if (chunks.length === 0) return;
      const { error } = await client.from('message_chunks').insert(
        chunks.map((c) => ({ user_id: userId, gmail_id: gmailId, chunk_index: c.index, content: c.content, embedding: vectorLiteral(c.embedding) })),
      );
      if (error) throw new Error(`memory.saveChunks failed: ${error.message}`);
    },

    async deleteAll(userId) {
      const { error } = await client.from('message_chunks').delete().eq('user_id', userId);
      if (error) throw new Error(`memory.deleteAll failed: ${error.message}`);
    },

    async match(userId, embedding, limit) {
      const { data, error } = await client.rpc('match_messages', { p_user: userId, p_query: vectorLiteral(embedding), p_count: limit });
      if (error) throw new Error(`memory.match failed: ${error.message}`);
      return toHits(data).slice(0, limit);
    },

    async related(userId, gmailId, limit) {
      const { data, error } = await client.rpc('related_messages', { p_user: userId, p_gmail_id: gmailId, p_count: limit });
      if (error) throw new Error(`memory.related failed: ${error.message}`);
      return toHits(data).slice(0, limit);
    },
  };
}
