import type { App } from '../app';
import { DemoUnavailableError, DEMO_TTL_MS } from '../demo/sessions';
import { ApiError } from '../http/envelope';
import type { Handler } from '../http/types';
import { sessionCookie, signSessionToken } from '../middleware/auth';

/** New demo accounts allowed per hour across all visitors; each one costs a mailbox copy and some AI budget. */
export const DEMO_SESSIONS_PER_HOUR = 12;

/**
 * POST /api/v1/demo/session: no sign-in. Creates a throwaway account holding a copy of the seeded mailbox and returns
 * a session token for it. The account is deleted after 24 hours.
 */
export function demoSessionHandler(getApp: () => App): Handler {
  return async () => {
    const app = getApp();
    const template = await app.demo.templateUserId();
    if (!template) throw new ApiError('DEMO_UNAVAILABLE', 'The demo mailbox is not available right now.');
    const hit = await app.limits.hit(template, 'demo-session', DEMO_SESSIONS_PER_HOUR, 3600);
    if (!hit.allowed) throw new ApiError('RATE_LIMITED', 'Too many demo sessions were started. Try again shortly.', { retryAfterSeconds: hit.retryAfterSeconds });
    try {
      const userId = await app.demo.create();
      const ttl = DEMO_TTL_MS / 1000;
      const token = signSessionToken(userId, app.config.jwtSecret, app.now(), ttl);
      return {
        status: 201,
        headers: { 'Set-Cookie': sessionCookie(token, ttl, app.config.frontendUrl.startsWith('https://')) },
        body: { token, expiresInSeconds: ttl },
      };
    } catch (err) {
      if (err instanceof DemoUnavailableError) throw new ApiError('DEMO_UNAVAILABLE', 'The demo mailbox is not available right now.');
      throw err;
    }
  };
}
