import type { CompleteRequest, Completion, Reasoner, StreamPart, StreamRequest } from '../../src/ai/reasoner';
import { EMBEDDING_DIMENSIONS, type Embedder } from '../../src/memory/embedder';
import type { Limits, LimitResult } from '../../src/limits';
import type { ChunkInput, MatchHit, MemoryStore } from '../../src/memory/store';

/** Deterministic bag-of-words embedder: words that two texts share raise their similarity, like a tiny real model. */
export class FakeEmbedder implements Embedder {
  readonly calls: string[][] = [];
  failWith: Error | null = null;
  async embed(texts: string[]): Promise<number[][]> {
    if (this.failWith) throw this.failWith;
    this.calls.push(texts);
    return texts.map(embedText);
  }
}

export function embedText(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []) {
    let h = 2166136261;
    for (const ch of word) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    v[h % EMBEDDING_DIMENSIONS] += 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

const dot = (a: number[], b: number[]): number => a.reduce((s, x, i) => s + x * b[i], 0);

export class FakeMemory implements MemoryStore {
  readonly chunks = new Map<string, Array<ChunkInput & { gmailId: string }>>(); // key: userId
  private for(userId: string): Array<ChunkInput & { gmailId: string }> {
    return this.chunks.get(userId) ?? [];
  }
  async indexedIds(userId: string, ids: string[]): Promise<Set<string>> {
    const have = new Set(this.for(userId).map((c) => c.gmailId));
    return new Set(ids.filter((id) => have.has(id)));
  }
  async saveChunks(userId: string, gmailId: string, chunks: ChunkInput[]): Promise<void> {
    const rest = this.for(userId).filter((c) => c.gmailId !== gmailId);
    this.chunks.set(userId, [...rest, ...chunks.map((c) => ({ ...c, gmailId }))]);
  }
  async deleteAll(userId: string): Promise<void> {
    this.chunks.delete(userId);
  }
  private best(userId: string, query: number[], exclude: string | null, limit: number): MatchHit[] {
    const bestPer = new Map<string, MatchHit>();
    for (const c of this.for(userId)) {
      if (c.gmailId === exclude) continue;
      const score = dot(c.embedding, query);
      const cur = bestPer.get(c.gmailId);
      if (!cur || score > cur.score) bestPer.set(c.gmailId, { gmailId: c.gmailId, content: c.content, score });
    }
    return [...bestPer.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }
  async match(userId: string, embedding: number[], limit: number): Promise<MatchHit[]> {
    return this.best(userId, embedding, null, limit);
  }
  async related(userId: string, gmailId: string, limit: number): Promise<MatchHit[]> {
    const first = this.for(userId).find((c) => c.gmailId === gmailId && c.index === 0);
    return first ? this.best(userId, first.embedding, gmailId, limit) : [];
  }
}

export class FakeLimits implements Limits {
  readonly hits = new Map<string, number>();
  readonly tokens = new Map<string, number>();
  async hit(userId: string, bucket: string, limit: number, windowSeconds: number): Promise<LimitResult> {
    const key = `${userId}:${bucket}`;
    const n = (this.hits.get(key) ?? 0) + 1;
    this.hits.set(key, n);
    return { allowed: n <= limit, remaining: Math.max(limit - n, 0), retryAfterSeconds: windowSeconds };
  }
  async tokensUsedToday(userId: string): Promise<number> {
    return this.tokens.get(userId) ?? 0;
  }
  async addTokens(userId: string, tokens: number): Promise<number> {
    const total = (this.tokens.get(userId) ?? 0) + tokens;
    this.tokens.set(userId, total);
    return total;
  }
}



/** Replies with queued texts in order; records every request so tests can check prompts. */
export class FakeReasoner implements Reasoner {
  readonly requests: CompleteRequest[] = [];
  readonly replies: Array<string | Error> = [];
  tokensPerCall = 100;
  reply(value: unknown): this {
    this.replies.push(typeof value === 'string' ? value : JSON.stringify(value));
    return this;
  }
  readonly streamRequests: StreamRequest[] = [];
  /** Text pieces yielded before a queued Error is thrown, to simulate a failure part-way through an answer. */
  streamTextBeforeError: string | null = null;
  async *stream(request: StreamRequest): AsyncGenerator<StreamPart> {
    this.streamRequests.push(request);
    const next = this.replies.shift();
    if (next === undefined) throw new Error('FakeReasoner has no reply queued');
    if (next instanceof Error) {
      if (this.streamTextBeforeError) yield { type: 'text', text: this.streamTextBeforeError };
      throw next;
    }
    for (let i = 0; i < next.length; i += 6) yield { type: 'text', text: next.slice(i, i + 6) };
    yield { type: 'done', tokens: this.tokensPerCall, truncated: false };
  }
  async complete(request: CompleteRequest): Promise<Completion> {
    this.requests.push(request);
    const next = this.replies.shift();
    if (next === undefined) throw new Error('FakeReasoner has no reply queued');
    if (next instanceof Error) throw next;
    return { text: next, tokens: this.tokensPerCall };
  }
}
