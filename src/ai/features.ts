import type { MessageRow } from '../db/messages';
import { CHAT_RULES, emailBlock, parseJsonObject, str, SYSTEM_RULES } from './prompts';
import type { Completion, Reasoner, StreamRequest } from './reasoner';
import { ReasonerError } from './reasoner';

export interface Usage {
  tokens: number;
}

async function ask(reasoner: Reasoner, usage: Usage, system: string, prompt: string, maxTokens: number): Promise<Record<string, unknown>> {
  const done: Completion = await reasoner.complete({ system: `${SYSTEM_RULES}\n${system}`, prompt, maxTokens });
  usage.tokens += done.tokens;
  const json = parseJsonObject(done.text);
  if (!json) throw new ReasonerError('the model did not return valid JSON');
  return json;
}

export interface Answer {
  answer: string;
  /** 1-based source numbers the answer relies on, only ones that were provided. */
  citations: number[];
}

/** Answers a question from numbered sources and cites them. */
export async function answerQuestion(reasoner: Reasoner, usage: Usage, question: string, sources: MessageRow[]): Promise<Answer> {
  if (sources.length === 0) return { answer: 'I could not find anything in your mail about that.', citations: [] };
  const prompt = `${sources.map((s, i) => emailBlock(s, i + 1)).join('\n\n')}\n\nQuestion: ${question}\n\nReturn {"answer": string, "citations": number[]} where citations are the email ids you used.`;
  const json = await ask(reasoner, usage, 'Answer the question concisely using only the emails.', prompt, 700);
  const answer = str(json.answer);
  if (!answer) throw new ReasonerError('the model returned no answer');
  const cited = Array.isArray(json.citations) ? json.citations : [];
  const citations = [...new Set(cited.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= sources.length))].sort((a, b) => a - b);
  return { answer, citations };
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

/** The streaming chat request: earlier turns as they were, then the retrieved emails and the new question. */
export function chatRequest(history: ChatTurn[], question: string, sources: MessageRow[]): StreamRequest {
  const block = sources.map((s, i) => emailBlock(s, i + 1)).join('\n\n');
  return {
    system: CHAT_RULES,
    messages: [...history, { role: 'user', content: `${block}\n\nQuestion: ${question}` }],
    maxTokens: 700,
  };
}

/** The distinct, valid [n] source markers in an answer, in order. Anything the model invents is dropped. */
export function citedNumbers(text: string, sourceCount: number): number[] {
  const found = [...text.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1]));
  return [...new Set(found.filter((n) => n >= 1 && n <= sourceCount))].sort((a, b) => a - b);
}

export interface ThreadSummary {
  summary: string;
  actionItems: Array<{ task: string; owner: string | null; due: string | null }>;
}

export async function summarizeThread(reasoner: Reasoner, usage: Usage, thread: MessageRow[]): Promise<ThreadSummary> {
  const recent = thread.slice(-10);
  const prompt = `${recent.map((m, i) => emailBlock(m, i + 1)).join('\n\n')}\n\nSummarize this conversation in 2 to 4 sentences and list the concrete action items. Return {"summary": string, "actionItems": [{"task": string, "owner": string|null, "due": string|null}]}.`;
  const json = await ask(reasoner, usage, 'Be factual and brief.', prompt, 800);
  const summary = str(json.summary);
  if (!summary) throw new ReasonerError('the model returned no summary');
  const items = Array.isArray(json.actionItems) ? json.actionItems : [];
  const actionItems = items.slice(0, 10).flatMap((i: unknown) => {
    const o = (i ?? {}) as Record<string, unknown>;
    const task = str(o.task, 300);
    return task ? [{ task, owner: str(o.owner, 100), due: str(o.due, 100) }] : [];
  });
  return { summary, actionItems };
}

/** A reply the user can edit and send themselves; never sent automatically. */
export async function draftReply(reasoner: Reasoner, usage: Usage, thread: MessageRow[], instruction: string | null, sender: string): Promise<{ text: string }> {
  const recent = thread.slice(-6);
  const prompt = `${recent.map((m, i) => emailBlock(m, i + 1)).join('\n\n')}\n\nWrite a reply to the last email from ${sender}.${instruction ? ` The user wants: ${instruction}` : ''}\nReturn {"text": string} with the plain-text body only, no subject line, no signature placeholder.`;
  const json = await ask(reasoner, usage, 'Write in a natural, polite and concise tone.', prompt, 800);
  const text = str(json.text, 6000);
  if (!text) throw new ReasonerError('the model returned no draft');
  return { text };
}

export type Priority = 'high' | 'normal' | 'low';

export async function triage(reasoner: Reasoner, usage: Usage, messages: MessageRow[]): Promise<Array<{ id: string; priority: Priority; reason: string }>> {
  if (messages.length === 0) return [];
  const prompt = `${messages.map((m, i) => emailBlock(m, i + 1)).join('\n\n')}\n\nRate how much attention each email needs: "high" (needs a reply or action soon), "normal", or "low" (newsletter, notification, no action). Return {"items": [{"id": number, "priority": "high"|"normal"|"low", "reason": string}]} with one entry per email.`;
  const json = await ask(reasoner, usage, 'Judge by what the email asks of the reader.', prompt, 1200);
  const items = Array.isArray(json.items) ? json.items : [];
  const out: Array<{ id: string; priority: Priority; reason: string }> = [];
  const seen = new Set<number>();
  for (const i of items) {
    const o = (i ?? {}) as Record<string, unknown>;
    const n = o.id;
    const priority = o.priority;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > messages.length || seen.has(n)) continue;
    if (priority !== 'high' && priority !== 'normal' && priority !== 'low') continue;
    seen.add(n);
    out.push({ id: messages[n - 1].gmail_id, priority, reason: str(o.reason, 200) ?? '' });
  }
  return out;
}

export interface DigestTopic {
  title: string;
  summary: string;
  messageIds: string[];
}

export async function digest(reasoner: Reasoner, usage: Usage, messages: MessageRow[]): Promise<DigestTopic[]> {
  if (messages.length === 0) return [];
  const prompt = `${messages.map((m, i) => emailBlock(m, i + 1)).join('\n\n')}\n\nGroup these emails into at most 6 topics. Return {"topics": [{"title": string, "summary": string, "emails": number[]}]}.`;
  const json = await ask(reasoner, usage, 'Summaries are one or two sentences.', prompt, 1200);
  const topics = Array.isArray(json.topics) ? json.topics : [];
  return topics.slice(0, 6).flatMap((t: unknown) => {
    const o = (t ?? {}) as Record<string, unknown>;
    const title = str(o.title, 120);
    const summary = str(o.summary, 600);
    const nums = Array.isArray(o.emails) ? o.emails.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= messages.length) : [];
    return title && summary && nums.length > 0 ? [{ title, summary, messageIds: [...new Set(nums)].map((n) => messages[n - 1].gmail_id) }] : [];
  });
}
