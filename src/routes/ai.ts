import type { App } from '../app';
import { answerQuestion, chatRequest, citedNumbers, digest, draftReply, summarizeThread, triage, type ChatTurn, type Usage } from '../ai/features';
import { isDemoUser } from '../demo/mailbox';
import { ApiError, toApiError } from '../http/envelope';
import { SSE_HEADERS, sseEvent } from '../http/sse';
import { rowToApi } from '../http/message';
import { queryValue, type Handler, type HttpRequest } from '../http/types';
import { withAuth } from '../middleware/auth';
import { requireAi } from './memory';

/** Model calls a user may start per minute, across all AI features. */
const AI_CALLS_PER_MINUTE = 10;
export const DEFAULT_DAILY_TOKEN_BUDGET = 100_000;

export const DEFAULT_DEMO_TOKEN_BUDGET = 15_000;

/** Demo visitors get a small budget of their own, since anyone can start one without signing in. */
const budget = (demo: boolean): number =>
  demo ? Number(process.env.AI_DEMO_TOKEN_BUDGET) || DEFAULT_DEMO_TOKEN_BUDGET : Number(process.env.AI_DAILY_TOKEN_BUDGET) || DEFAULT_DAILY_TOKEN_BUDGET;

/** The checks every model call passes before it starts: opt-in, per-minute limit, daily token budget. */
async function gate(app: App, userId: string): Promise<void> {
  const user = await requireAi(app, userId, 'ai', AI_CALLS_PER_MINUTE);
  const demo = isDemoUser(user);
  const used = await app.limits.tokensUsedToday(userId);
  if (used >= budget(demo)) {
    throw new ApiError('AI_BUDGET_EXCEEDED', demo ? 'The demo AI limit has been reached. Sign in with Google to use your own mailbox.' : 'The daily AI limit has been reached. It resets tomorrow.', { usedTokens: used, dailyTokens: budget(demo) });
  }
}

/** Adds the tokens a call used to the user's daily total; a failure to record is logged, never thrown. */
async function record(app: App, userId: string, usage: Usage): Promise<void> {
  if (usage.tokens > 0) await app.limits.addTokens(userId, usage.tokens).catch((err: unknown) => app.log('ai usage not recorded', err instanceof Error ? err.message : err));
}

/** Gate around a model call; the tokens it used are recorded after. */
async function runAi<T>(app: App, userId: string, work: (usage: Usage) => Promise<T>): Promise<T> {
  await gate(app, userId);
  const usage: Usage = { tokens: 0 };
  try {
    return await work(usage);
  } finally {
    await record(app, userId, usage);
  }
}

function ai<T>(getApp: () => App, run: (app: App, userId: string, req: HttpRequest, usage: Usage) => Promise<T>): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const body = await runAi(app, userId, (usage) => run(app, userId, req, usage));
      return { status: 200, body };
    },
    () => getApp().now(),
  );
}

const invalid = (field: string, message: string): ApiError => new ApiError('VALIDATION_FAILED', 'The request failed validation.', { fields: { [field]: message } });
const bodyOf = (req: HttpRequest): Record<string, unknown> => (req.body !== null && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {});

/** POST /api/v1/ai/ask { question }: an answer grounded in the user's mail, with the emails it came from. */
export function askHandler(getApp: () => App): Handler {
  return ai(getApp, async (app, userId, req, usage) => {
    const question = bodyOf(req).question;
    if (typeof question !== 'string' || question.trim() === '' || question.length > 500) throw invalid('question', 'is required, 1 to 500 characters');
    const [embedding] = await app.embedder.embed([question]);
    const hits = await app.memory.match(userId, embedding, 6);
    const rows = (await Promise.all(hits.map((h) => app.messages.getMessageRow(userId, h.gmailId)))).flatMap((r) => (r ? [r] : []));
    const { answer, citations } = await answerQuestion(app.reasoner, usage, question.trim(), rows);
    return { answer, citations: citations.map((n) => ({ number: n, message: rowToApi(rows[n - 1]) })) };
  });
}

/** POST /api/v1/threads/:threadId/summary */
export function threadSummaryHandler(getApp: () => App): Handler {
  return ai(getApp, async (app, userId, req, usage) => {
    const threadId = queryValue(req, 'threadId');
    if (!threadId) throw invalid('threadId', 'is required');
    const thread = await app.messages.listThread(userId, threadId);
    if (thread.length === 0) throw new ApiError('NOT_FOUND', 'No thread with this id was found.');
    return { threadId, ...(await summarizeThread(app.reasoner, usage, thread)) };
  });
}

/** POST /api/v1/messages/:id/draft-reply { instruction? }: draft text only; nothing is saved or sent. */
export function draftReplyHandler(getApp: () => App): Handler {
  return ai(getApp, async (app, userId, req, usage) => {
    const id = queryValue(req, 'id');
    const instruction = bodyOf(req).instruction;
    if (instruction !== undefined && (typeof instruction !== 'string' || instruction.length > 500)) throw invalid('instruction', 'must be at most 500 characters');
    const row = id ? await app.messages.getMessageRow(userId, id) : null;
    if (!row) throw new ApiError('NOT_FOUND', 'No message with this id was found.');
    const thread = await app.messages.listThread(userId, row.thread_id);
    const sender = row.from_name ?? row.from_address ?? 'the sender';
    return { draft: await draftReply(app.reasoner, usage, thread.length > 0 ? thread : [row], typeof instruction === 'string' && instruction.trim() !== '' ? instruction.trim() : null, sender) };
  });
}

/** POST /api/v1/ai/triage { limit? }: priority for the newest unread inbox mail. */
export function triageHandler(getApp: () => App): Handler {
  return ai(getApp, async (app, userId, req, usage) => {
    const limit = bodyOf(req).limit ?? 10;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 15) throw invalid('limit', 'must be an integer from 1 to 15');
    const rows = await app.messages.listMessages(userId, { limit, label: 'INBOX', unread: true });
    return { items: await triage(app.reasoner, usage, rows) };
  });
}

/** POST /api/v1/ai/digest: the newest inbox mail grouped into topics. */
export function digestHandler(getApp: () => App): Handler {
  return ai(getApp, async (app, userId, _req, usage) => {
    const rows = await app.messages.listMessages(userId, { limit: 25, label: 'INBOX' });
    const topics = await digest(app.reasoner, usage, rows);
    return { topics };
  });
}

const MAX_HISTORY_TURNS = 10;
const MAX_TURN_CHARS = 4000;

/** Validates the earlier turns of a chat: alternating roles, starting with the user and ending with the assistant. */
function parseHistory(value: unknown): ChatTurn[] {
  if (value === undefined) return [];
  const bad = (message: string): ApiError => invalid('history', message);
  if (!Array.isArray(value) || value.length > MAX_HISTORY_TURNS) throw bad(`must be an array of at most ${MAX_HISTORY_TURNS} turns`);
  const turns = value.map((v): ChatTurn => {
    const o = (v ?? {}) as Record<string, unknown>;
    if ((o.role !== 'user' && o.role !== 'assistant') || typeof o.content !== 'string' || o.content.trim() === '' || o.content.length > MAX_TURN_CHARS) {
      throw bad(`each turn needs a role (user or assistant) and content of 1 to ${MAX_TURN_CHARS} characters`);
    }
    return { role: o.role, content: o.content };
  });
  turns.forEach((turn, i) => {
    if (turn.role !== (i % 2 === 0 ? 'user' : 'assistant')) throw bad('turns must alternate, starting with the user and ending with the assistant');
  });
  if (turns.length % 2 === 1) throw bad('turns must alternate, starting with the user and ending with the assistant');
  return turns;
}

/**
 * POST /api/v1/ai/chat { question, history? }: the answer to a question about the user's mail, streamed as server-sent
 * events. `sources` (the retrieved emails) first, then `token` events with pieces of the answer, then `done` with the
 * citation numbers that point at real sources. Failures before the stream starts are ordinary error responses; a
 * failure part-way is an `error` event.
 */
export function chatHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const body = bodyOf(req);
      const question = body.question;
      if (typeof question !== 'string' || question.trim() === '' || question.length > 500) throw invalid('question', 'is required, 1 to 500 characters');
      const q = question.trim();
      const history = parseHistory(body.history);
      await gate(app, userId);

      const lastAsked = [...history].reverse().find((t) => t.role === 'user')?.content ?? '';
      const retrievalQuery = `${lastAsked.slice(0, 200)}\n${q}`.trim().slice(0, 500);
      const [embedding] = await app.embedder.embed([retrievalQuery]);
      const hits = await app.memory.match(userId, embedding, 6);
      const rows = (await Promise.all(hits.map((h) => app.messages.getMessageRow(userId, h.gmailId)))).flatMap((r) => (r ? [r] : []));

      async function* events(): AsyncGenerator<string> {
        const usage: Usage = { tokens: 0 };
        try {
          yield sseEvent('sources', { sources: rows.map((r, i) => ({ number: i + 1, message: rowToApi(r) })) });
          if (rows.length === 0) {
            const none = 'I could not find anything in your mail about that.';
            yield sseEvent('token', { text: none });
            yield sseEvent('done', { citations: [], truncated: false });
            return;
          }
          let answer = '';
          for await (const part of app.reasoner.stream(chatRequest(history, q, rows))) {
            if (part.type === 'text') {
              answer += part.text;
              yield sseEvent('token', { text: part.text });
            } else {
              usage.tokens += part.tokens;
              yield sseEvent('done', { citations: citedNumbers(answer, rows.length), truncated: part.truncated });
            }
          }
        } catch (err) {
          const e = toApiError(err, app.log);
          yield sseEvent('error', { code: e.code, message: e.message });
        } finally {
          await record(app, userId, usage);
        }
      }
      return { status: 200, headers: { ...SSE_HEADERS }, stream: events() };
    },
    () => getApp().now(),
  );
}
