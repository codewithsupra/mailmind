import * as Sentry from '@sentry/nextjs';

/** Error codes that mean something is wrong on our side or upstream, as opposed to a client mistake. */
const REPORTABLE = new Set(['INTERNAL_ERROR', 'CONFIG_ERROR', 'AI_UPSTREAM_ERROR', 'GMAIL_UPSTREAM_ERROR']);

export function shouldReport(code: string): boolean {
  return REPORTABLE.has(code);
}

/** Sends an error to Sentry. A no-op when SENTRY_DSN is not set, so local runs and tests need nothing. */
export function reportError(err: unknown, context: { requestId: string; route: string; code: string }): void {
  if (!process.env.SENTRY_DSN) return;
  Sentry.withScope((scope) => {
    scope.setTag('request_id', context.requestId);
    scope.setTag('error_code', context.code);
    scope.setTag('route', context.route);
    Sentry.captureException(err);
  });
}

export interface AccessLog {
  requestId: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  code?: string;
}

/** One JSON line per request: easy to search in Vercel logs by request id. Never includes bodies, headers or tokens. */
export function writeAccessLog(entry: AccessLog): void {
  if (process.env.NODE_ENV === 'test') return;
  console.log(JSON.stringify({ level: 'info', msg: 'request', ...entry }));
}
