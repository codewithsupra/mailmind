import type { App } from '../app';
import { withMailbox } from '../app';
import type { Handler } from '../http/types';
import { withAuth } from '../middleware/auth';
import { requireUser } from './messages';

/** GET /api/v1/labels: the Gmail label catalogue with live message and thread counts. */
export function listLabelsHandler(getApp: () => App): Handler {
  return withAuth(
    () => getApp().config.jwtSecret,
    async (_req, { userId }) => {
      const app = getApp();
      const user = await requireUser(app, userId);
      const labels = await withMailbox(app, user, (mailbox) => mailbox.listLabels());
      return { status: 200, body: { labels } };
    },
    () => getApp().now(),
  );
}
