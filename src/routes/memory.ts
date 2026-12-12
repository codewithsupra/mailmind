import type { App } from '../app';
import type { UserRecord } from '../db/users';
import { ApiError } from '../http/envelope';
import { rowToApi, type ApiMessage } from '../http/message';
import { queryValue, type Handler, type HttpRequest } from '../http/types';
import { withAuth } from '../middleware/auth';
import type { MatchHit } from '../memory/store';
import { requireUser } from './messages';

const SEARCH_LIMIT_PER_MINUTE = 30;
const DEFAULT_RESULTS = 10;
const MAX_RESULTS = 20;

export interface SearchResult {
  message: ApiMessage;
  /** Cosine similarity of the best-matching passage, 0 to 1. */
  score: number;
  /** The passage that matched. */
  excerpt: string;
}

function parseLimit(req: HttpRequest): number {
  const raw = queryValue(req, 'limit');
  if (raw === undefined) return DEFAULT_RESULTS;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= 1 && n <= MAX_RESULTS)) {
    throw new ApiError('VALIDATION_FAILED', 'The request failed validation.', { fields: { limit: `must be an integer from 1 to ${MAX_RESULTS}` } });
  }
  return n;
}

/** Looks up the stored message of each hit (this user's only) and drops hits whose message is gone. */
export async function hydrate(app: App, userId: string, hits: MatchHit[]): Promise<SearchResult[]> {
  const rows = await Promise.all(hits.map((h) => app.messages.getMessageRow(userId, h.gmailId)));
  const out: SearchResult[] = [];
  hits.forEach((h, i) => {
    const row = rows[i];
    if (row) out.push({ message: rowToApi(row), score: Math.round(h.score * 1000) / 1000, excerpt: h.content });
  });
  return out;
}

/** The AI feature gate every AI route shares: opted in, and inside the per-minute limit. */
export async function requireAi(app: App, userId: string, bucket: string, limit: number): Promise<UserRecord> {
  const user = await requireUser(app, userId);
  if (!user.aiEnabled) throw new ApiError('AI_DISABLED', 'AI features are off. Turn them on in settings first.');
  const hit = await app.limits.hit(user.id, bucket, limit, 60);
  if (!hit.allowed) throw new ApiError('RATE_LIMITED', 'Too many requests. Try again shortly.', { retryAfterSeconds: hit.retryAfterSeconds });
  return user;
}

/** GET /api/v1/search?q=&limit=: semantic search over the user's indexed mail. */
export function searchHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const q = queryValue(req, 'q')?.trim();
      if (!q || q.length > 500) {
        throw new ApiError('VALIDATION_FAILED', 'The request failed validation.', { fields: { q: 'is required, 1 to 500 characters' } });
      }
      const limit = parseLimit(req);
      await requireAi(app, userId, 'search', SEARCH_LIMIT_PER_MINUTE);
      const [embedding] = await app.embedder.embed([q]);
      const hits = await app.memory.match(userId, embedding, limit);
      return { status: 200, body: { results: await hydrate(app, userId, hits) } };
    },
    () => getApp().now(),
  );
}

/** GET /api/v1/messages/:id/related?limit=: mail similar to one message. */
export function relatedHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const id = queryValue(req, 'id');
      if (!id) throw new ApiError('VALIDATION_FAILED', 'The message id is missing.');
      const limit = parseLimit(req);
      await requireAi(app, userId, 'related', SEARCH_LIMIT_PER_MINUTE);
      if (!(await app.messages.getMessageRow(userId, id))) throw new ApiError('NOT_FOUND', 'No message with this id was found.');
      const hits = await app.memory.related(userId, id, limit);
      return { status: 200, body: { results: await hydrate(app, userId, hits) } };
    },
    () => getApp().now(),
  );
}
