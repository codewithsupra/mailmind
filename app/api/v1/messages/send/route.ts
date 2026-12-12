import { clientRoute } from '../../../../../src/http/next';
import { sendHandler } from '../../../../../src/routes/messages';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const route = clientRoute(['POST'], sendHandler);
export const GET = route;
export const POST = route;
export const PUT = route;
export const PATCH = route;
export const DELETE = route;
export const OPTIONS = route;
