import { clientRoute } from '../../../../src/http/next';
import { createDraftHandler } from '../../../../src/routes/drafts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const route = clientRoute(['POST'], createDraftHandler);
export const GET = route;
export const POST = route;
export const PUT = route;
export const PATCH = route;
export const DELETE = route;
export const OPTIONS = route;
