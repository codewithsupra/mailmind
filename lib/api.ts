'use client';

import { drainSse, type SseEvent } from './sse';

/** The session lives in an HttpOnly cookie the browser sends by itself; scripts here can never read it. */
const CSRF = { 'X-Requested-With': 'mailmind' };

/** Fired when the server says the session is gone, so the app can show the landing page. */
export const SIGNED_OUT_EVENT = 'mailmind:signed-out';

export class ApiClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Whether a valid session cookie exists, asked of the server (the cookie itself is invisible to scripts). */
export async function hasSession(): Promise<boolean> {
  try {
    return (await fetch('/api/v1/settings', { headers: CSRF })).ok;
  } catch {
    return false;
  }
}

/** Ends the session: the server clears the cookie. */
export async function signOut(): Promise<void> {
  await fetch('/api/v1/auth/logout', { method: 'POST', headers: CSRF }).catch(() => undefined);
}

/** Starts a demo session (no sign-in): the server makes a throwaway mailbox and sets the session cookie. */
export async function startDemo(): Promise<void> {
  const res = await fetch('/api/v1/demo/session', { method: 'POST', headers: CSRF });
  if (!res.ok) {
    const parsed = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
    throw new ApiClientError(parsed?.error?.code ?? 'INTERNAL_ERROR', parsed?.error?.message ?? 'The demo could not be started.', res.status);
  }
}

export function signInUrl(): string {
  return '/api/v1/auth/google/start';
}

type Query = Record<string, string | number | boolean | undefined>;

function url(path: string, query?: Query): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) params.set(k, String(v));
  const qs = params.toString();
  return `/api/v1${path}${qs ? `?${qs}` : ''}`;
}

async function raw(method: string, path: string, body?: unknown, query?: Query): Promise<Response> {
  const res = await fetch(url(path, query), {
    method,
    headers: { ...CSRF, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const parsed = (await res.json().catch(() => null)) as { error?: { code: string; message: string; details?: Record<string, unknown> } } | null;
    const err = new ApiClientError(parsed?.error?.code ?? 'INTERNAL_ERROR', parsed?.error?.message ?? 'Something went wrong.', res.status, parsed?.error?.details);
    if (err.code === 'UNAUTHENTICATED' || err.code === 'GMAIL_TOKEN_REVOKED') {
      window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    }
    throw err;
  }
  return res;
}

export async function api<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  const res = await raw(method, path, body, query);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

/** POSTs to a streaming endpoint and calls `onEvent` for each server-sent event as it arrives. */
export async function streamPost(path: string, body: unknown, onEvent: (e: SseEvent) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(url(path), {
    method: 'POST',
    headers: { ...CSRF, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const parsed = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
    throw new ApiClientError(parsed?.error?.code ?? 'INTERNAL_ERROR', parsed?.error?.message ?? 'Something went wrong.', res.status);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const drained = drainSse(buffer);
    buffer = drained.rest;
    drained.events.forEach(onEvent);
  }
}

/** Downloads an attachment through the API (the endpoint needs the Bearer token, so a plain link will not do). */
export async function downloadAttachment(messageId: string, attachmentId: string, filename: string): Promise<void> {
  const res = await raw('GET', `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
  const blobUrl = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
}

/** Uploads a file straight to storage through a signed URL and returns the id to send with a message. */
export async function uploadAttachment(file: File): Promise<string> {
  const ticket = await api<{ attachmentId: string; uploadUrl: string }>('POST', '/attachments', { filename: file.name, sizeBytes: file.size });
  const put = await fetch(ticket.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
  if (!put.ok) throw new ApiClientError('INTERNAL_ERROR', 'The file could not be uploaded.', put.status);
  return ticket.attachmentId;
}

export function friendlyError(err: unknown): string {
  if (err instanceof ApiClientError) {
    switch (err.code) {
      case 'GMAIL_RATE_LIMITED':
      case 'RATE_LIMITED':
        return 'Too many requests. Please wait a moment.';
      case 'GMAIL_UPSTREAM_ERROR':
        return 'Gmail is not responding. Try again shortly.';
      case 'AI_DISABLED':
        return 'Turn on AI features in settings first.';
      case 'AI_BUDGET_EXCEEDED':
        return 'The daily AI limit has been reached.';
      case 'AI_UPSTREAM_ERROR':
        return 'The AI service could not answer. Try again.';
      case 'ATTACHMENT_TOO_LARGE':
        return err.message;
      case 'VALIDATION_FAILED':
        return 'Please check the highlighted fields.';
      case 'NOT_FOUND':
        return 'That item is no longer available.';
      default:
        return 'Something went wrong. Please try again.';
    }
  }
  return 'Something went wrong. Please try again.';
}
