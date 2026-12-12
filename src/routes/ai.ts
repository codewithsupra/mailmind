import type { App } from '../app';
import { answerQuestion, digest, draftReply, summarizeThread, triage, type Usage } from '../ai/features';
import { isDemoUser } from '../demo/mailbox';
import { ApiError } from '../http/envelope';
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

/** Gate (opt-in, per-minute limit, daily token budget) around a model call; the tokens it used are recorded after. */
async function runAi<T>(app: App, userId: string, work: (usage: Usage) => Promise<T>): Promise<T> {
  const user = await requireAi(app, userId, 'ai', AI_CALLS_PER_MINUTE);
  const demo = isDemoUser(user);
  const used = await app.limits.tokensUsedToday(userId);
  if (used >= budget(demo)) {
    throw new ApiError('AI_BUDGET_EXCEEDED', demo ? 'The demo AI limit has been reached. Sign in with Google to use your own mailbox.' : 'The daily AI limit has been reached. It resets tomorrow.', { usedTokens: used, dailyTokens: budget(demo) });
  }
  const usage: Usage = { tokens: 0 };
  try {
    return await work(usage);
  } finally {
    if (usage.tokens > 0) await app.limits.addTokens(userId, usage.tokens).catch((err: unknown) => app.log('ai usage not recorded', err instanceof Error ? err.message : err));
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
