import { clientRoute, type RouteFn } from '../../../../../src/http/next';
import { updateDraftHandler, deleteDraftHandler } from '../../../../../src/routes/drafts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const r0 = clientRoute(['PATCH'], updateDraftHandler);
const r1 = clientRoute(['DELETE'], deleteDraftHandler);
const route: RouteFn = (request, context) => (request.method === 'DELETE' ? r1 : r0)(request, context);
export const GET = route;
export const POST = route;
export const PUT = route;
export const PATCH = route;
export const DELETE = route;
export const OPTIONS = route;
