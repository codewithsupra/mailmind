import request from 'supertest';
import { setAppForTests } from '../../src/app';
import { reportError, shouldReport } from '../../src/observability';
import { makeHarness } from '../helpers/fakes';
import { createTestServer } from '../helpers/server';

jest.mock('@vercel/functions', () => ({ waitUntil: () => undefined }));
const captureException = jest.fn();
jest.mock('@sentry/nextjs', () => ({
  withScope: (fn: (scope: { setTag: jest.Mock }) => void) => fn({ setTag: jest.fn() }),
  captureException: (...args: unknown[]) => captureException(...args),
}));

describe('observability', () => {
  afterEach(() => {
    delete process.env.SENTRY_DSN;
    captureException.mockReset();
  });

  it('reports only our-side or upstream failures, never client mistakes', () => {
    for (const code of ['INTERNAL_ERROR', 'CONFIG_ERROR', 'AI_UPSTREAM_ERROR', 'GMAIL_UPSTREAM_ERROR']) expect(shouldReport(code)).toBe(true);
    for (const code of ['UNAUTHENTICATED', 'VALIDATION_FAILED', 'NOT_FOUND', 'RATE_LIMITED', 'AI_DISABLED']) expect(shouldReport(code)).toBe(false);
  });

  it('does nothing without a DSN, and captures with one', () => {
    reportError(new Error('boom'), { requestId: 'r1', route: '/x', code: 'INTERNAL_ERROR' });
    expect(captureException).not.toHaveBeenCalled();
    process.env.SENTRY_DSN = 'https://key@example.ingest.sentry.io/1';
    reportError(new Error('boom'), { requestId: 'r1', route: '/x', code: 'INTERNAL_ERROR' });
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it('puts a unique X-Request-Id on every response, errors included', async () => {
    setAppForTests(makeHarness().app);
    const server = createTestServer();
    const ok = await request(server).get('/api/v1/messages');
    const other = await request(server).post('/api/v1/messages');
    expect(ok.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(other.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(ok.headers['x-request-id']).not.toBe(other.headers['x-request-id']);
    setAppForTests(undefined);
  });
});
