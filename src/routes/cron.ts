import { createHash, timingSafeEqual } from 'node:crypto';
import type { App } from '../app';
import { renewWatches } from '../cron/renewWatch';
import { syncStaleAccounts } from '../cron/staleSync';
import { DEMO_TTL_MS, withoutDemoAccounts } from '../demo/sessions';
import { ApiError } from '../http/envelope';
import type { Handler } from '../http/types';

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Constant-time Bearer check; an unset CRON_SECRET rejects everything. */
export function verifyCronSecret(header: string | string[] | undefined, secret: string | undefined): boolean {
  const value = Array.isArray(header) ? header[0] : header;
  const match = value ? /^Bearer\s+(\S+)$/i.exec(value) : null;
  if (!secret || !match) return false;
  return timingSafeEqual(digest(match[1]), digest(secret));
}

/**
 * GET /api/cron/renew-watch: invoked daily by Vercel Cron, which sends `Authorization: Bearer $CRON_SECRET`.
 * Renews the Gmail watch for accounts whose watch expires within 24 hours, then catches up accounts with no sync in
 * the last 24 hours (A7).
 */
export function renewWatchHandler(getApp: () => App): Handler {
  return async (req) => {
    const app = getApp();
    if (!verifyCronSecret(req.headers.authorization, app.config.cronSecret)) {
      throw new ApiError('UNAUTHENTICATED', 'A valid cron secret is required.');
    }
    const openMailbox = (user: Parameters<typeof app.openMailbox>[0]) => app.openMailbox(user);
    // Watches first, so an account found revoked there is already excluded from the stale-sync pass.
    const users = withoutDemoAccounts(app.users);
    const watches = await renewWatches({ users, openMailbox, now: app.now, log: app.log });
    const stale = await syncStaleAccounts({ users, messages: app.messages, openMailbox, now: app.now, log: app.log });
    const demoPurged = await app.demo.purgeExpired(new Date(app.now().getTime() - DEMO_TTL_MS)).catch((err: unknown) => {
      app.log('demo cleanup failed', err instanceof Error ? err.message : err);
      return 0;
    });
    const body = {
      ...watches,
      demoPurged,
      reauthRequired: watches.reauthRequired + stale.reauthRequired,
      staleAccounts: stale.staleAccounts,
      staleSynced: stale.staleSynced,
      staleFailed: stale.staleFailed,
    };
    return { status: 200, body };
  };
}
