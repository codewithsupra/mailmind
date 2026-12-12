import { clientRoute } from '../../../../src/http/next';
import { searchHandler } from '../../../../src/routes/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const route = clientRoute(['GET'], searchHandler);
export const GET = route;
export const POST = route;
export const PUT = route;
export const PATCH = route;
export const DELETE = route;
export const OPTIONS = route;
