import { clientRoute, type RouteFn } from '../../../../../src/http/next';
import { getMessageHandler, patchMessageHandler } from '../../../../../src/routes/message-actions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const first = clientRoute(['GET'], getMessageHandler);
const second = clientRoute(['PATCH'], patchMessageHandler);
const route: RouteFn = (request, context) => (request.method === 'PATCH' ? second : first)(request, context);
export const GET = route;
export const POST = route;
export const PUT = route;
export const PATCH = route;
export const DELETE = route;
export const OPTIONS = route;
