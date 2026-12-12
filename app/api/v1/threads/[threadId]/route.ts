import { clientRoute, type RouteFn } from '../../../../../src/http/next';
import { getThreadHandler } from '../../../../../src/routes/threads';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const route = clientRoute(['GET'], getThreadHandler);
export const GET = route;
export const POST = route;
export const PUT = route;
export const PATCH = route;
export const DELETE = route;
export const OPTIONS = route;
