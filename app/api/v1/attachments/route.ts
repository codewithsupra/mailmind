import { clientRoute } from '../../../../src/http/next';
import { createUploadHandler } from '../../../../src/routes/attachments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const route = clientRoute(['POST'], createUploadHandler);
export const GET = route;
export const POST = route;
export const PUT = route;
export const PATCH = route;
export const DELETE = route;
export const OPTIONS = route;
