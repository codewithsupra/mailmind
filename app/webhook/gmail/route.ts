import { serverRoute } from '../../../src/http/next';
import { webhookHandler } from '../../../src/routes/webhook';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const route = serverRoute(['POST'], webhookHandler);
export const GET = route;
export const POST = route;
export const PUT = route;
export const PATCH = route;
export const DELETE = route;
export const OPTIONS = route;
