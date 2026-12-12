import type { App } from '../app';
import { isDemoUser } from '../demo/mailbox';
import { ApiError } from '../http/envelope';
import type { Handler } from '../http/types';
import { withAuth } from '../middleware/auth';
import { indexMessages, MAX_INDEX_BATCH } from '../memory/ingest';
import { requireUser } from './messages';

/** Most recent messages embedded when a user switches AI on. */
const BACKFILL_MESSAGES = 200;

/** GET /api/v1/settings and PATCH /api/v1/settings { aiEnabled }. */
export function settingsHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const user = await requireUser(app, userId);
      if (req.method === 'GET') return { status: 200, body: { settings: { aiEnabled: user.aiEnabled, demo: isDemoUser(user) } } };
      if (req.method !== 'PATCH') throw new ApiError('METHOD_NOT_ALLOWED', 'Use GET or PATCH for this route.');
      const body = req.body as { aiEnabled?: unknown } | null | undefined;
      if (typeof body?.aiEnabled !== 'boolean') {
        throw new ApiError('VALIDATION_FAILED', 'The request failed validation.', { fields: { aiEnabled: 'must be true or false' } });
      }
      await app.users.setAiEnabled(user.id, body.aiEnabled);
      let background: Promise<void> | undefined;
      if (body.aiEnabled && !user.aiEnabled) {
        background = backfill(app, user.id);
      } else if (!body.aiEnabled && user.aiEnabled) {
        // Switching off removes the stored embeddings; the mail itself stays.
        await app.memory.deleteAll(user.id);
      }
      return { status: 200, body: { settings: { aiEnabled: body.aiEnabled } }, background };
    },
    () => getApp().now(),
  );
}

/** Embeds the most recent mail in batches. Never rejects: the user can retry by toggling. */
async function backfill(app: App, userId: string): Promise<void> {
  try {
    const rows = await app.messages.listMessages(userId, { limit: BACKFILL_MESSAGES });
    for (let i = 0; i < rows.length; i += MAX_INDEX_BATCH) await indexMessages(app, userId, rows.slice(i, i + MAX_INDEX_BATCH));
  } catch (err) {
    app.log('ai backfill failed', err instanceof Error ? err.message : err);
  }
}
