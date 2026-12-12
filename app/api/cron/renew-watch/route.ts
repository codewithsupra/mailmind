import { serverRoute } from '../../../../src/http/next';
import { renewWatchHandler } from '../../../../src/routes/cron';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const route = serverRoute(['GET', 'POST'], renewWatchHandler);
export const GET = route;
export const POST = route;
export const PUT = route;
export const PATCH = route;
export const DELETE = route;
export const OPTIONS = route;
