import { clientRoute } from '../../../../../../src/http/next';
import { threadSummaryHandler } from '../../../../../../src/routes/ai';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const route = clientRoute(['POST'], threadSummaryHandler);
export const GET = route;
export const POST = route;
export const PUT = route;
export const PATCH = route;
export const DELETE = route;
export const OPTIONS = route;
