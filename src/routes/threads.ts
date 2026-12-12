import type { App } from '../app';
import { ApiError } from '../http/envelope';
import { rowToApi } from '../http/message';
import { queryValue, type Handler } from '../http/types';
import { withAuth } from '../middleware/auth';
import { requireUser } from './messages';

/** GET /api/v1/threads/:threadId: every stored message of the thread, oldest first. */
export function getThreadHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (req, { userId }) => {
      const app = getApp();
      const threadId = queryValue(req, 'threadId');
      if (!threadId) throw new ApiError('VALIDATION_FAILED', 'The thread id is missing.', { fields: { threadId: 'is required' } });
      const user = await requireUser(app, userId);
      const rows = await app.messages.listThread(user.id, threadId);
      if (rows.length === 0) throw new ApiError('NOT_FOUND', 'No thread with this id was found.');
      return { status: 200, body: { threadId, messages: rows.map(rowToApi) } };
    },
    () => getApp().now(),
  );
}
