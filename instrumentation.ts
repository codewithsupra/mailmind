import * as Sentry from '@sentry/nextjs';

export function register(): void {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !process.env.SENTRY_DSN) return;
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.VERCEL_ENV ?? 'development',
    tracesSampleRate: 0.1,
    // Mail is private: never attach IP addresses, cookies or request bodies.
    sendDefaultPii: false,
  });
}

export const onRequestError = Sentry.captureRequestError;
