import { reportError, shouldReport, writeAccessLog } from '../observability';
import { waitUntil } from '@vercel/functions';
import { getApp, type App } from '../app';
import { ApiError, toApiError } from './envelope';
import type { Handler, HttpRequest, HttpResponse } from './types';

export interface RouteOptions {
  /** Methods the route accepts; anything else gets 405 with an Allow header. */
  methods: string[];
  /** Origin allowed to call the API from a browser. Omit to send no CORS headers. */
  corsOrigin?: () => string | undefined;
  waitUntil?: (promise: Promise<unknown>) => void;
  log?: (message: string, detail?: unknown) => void;
}

/** Dynamic path segments Next.js passes to a route handler (a promise since Next 15). */
export interface RouteContext {
  params: Promise<Record<string, string | string[] | undefined>>;
}

export type RouteFn = (request: Request, context: RouteContext) => Promise<Response>;

export function frontendOrigin(): string | undefined {
  try {
    return new URL(process.env.FRONTEND_URL ?? '').origin;
  } catch {
    return undefined;
  }
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

async function readBody(request: Request): Promise<unknown> {
  const raw = await request.text();
  if (raw === '') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiError('VALIDATION_FAILED', 'The request body is not valid JSON.');
  }
}

/**
 * Turns a framework-agnostic Handler into a Web-standard route function (Next.js route handlers, tests). Enforces
 * the method list, answers CORS preflight, turns every thrown error into the contract's error envelope, and hands
 * background work to waitUntil before the response is returned.
 */
export function toRoute(handler: Handler, options: RouteOptions): RouteFn {
  const log = options.log ?? ((message, detail) => console.error(message, detail ?? ''));
  const keepAlive = options.waitUntil ?? waitUntil;

  return async (request, context) => {
    const startedAt = Date.now();
    const requestId = crypto.randomUUID();
    const finish = (response: Response, code?: string): Response => {
      response.headers.set('X-Request-Id', requestId);
      writeAccessLog({ requestId, method: request.method, path: new URL(request.url).pathname, status: response.status, ms: Date.now() - startedAt, code });
      return response;
    };
    const cors: Record<string, string> = {};
    const origin = options.corsOrigin?.();
    if (origin) {
      cors['Access-Control-Allow-Origin'] = origin;
      cors['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
      cors['Access-Control-Allow-Methods'] = [...options.methods, 'OPTIONS'].join(', ');
      cors.Vary = 'Origin';
    }
    try {
      const method = request.method.toUpperCase();
      if (method === 'OPTIONS') return finish(new Response(null, { status: 204, headers: cors }));
      if (!options.methods.includes(method)) {
        throw Object.assign(new ApiError('METHOD_NOT_ALLOWED', `Use ${options.methods.join(' or ')} for this route.`), {
          allow: options.methods.join(', '),
        });
      }

      const query: Record<string, string | string[] | undefined> = {};
      for (const [key, value] of new URL(request.url).searchParams) query[key] = value;
      for (const [key, value] of Object.entries((await context.params) ?? {})) query[key] = value;
      const headers: Record<string, string> = {};
      request.headers.forEach((value, key) => {
        headers[key] = value;
      });

      const req: HttpRequest = { method, headers, query, body: await readBody(request) };
      const response: HttpResponse = await handler(req);
      if (response.background) keepAlive(response.background);
      const responseHeaders = { ...cors, ...response.headers };
      if (response.stream) {
        const iterator = response.stream[Symbol.asyncIterator]();
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const next = await iterator.next();
              if (next.done) controller.close();
              else controller.enqueue(encoder.encode(next.value));
            } catch (err) {
              log('stream failed', err instanceof Error ? err.message : err);
              controller.close();
            }
          },
          // The reader went away (tab closed, Stop pressed): let the producer finish its bookkeeping.
          async cancel() {
            await iterator.return?.();
          },
        });
        return finish(new Response(body, { status: response.status, headers: { 'Cache-Control': 'no-cache, no-transform', ...responseHeaders } }));
      }
      if (response.bytes) return finish(new Response(Buffer.from(response.bytes), { status: response.status, headers: responseHeaders }));
      if (response.body === undefined) return finish(new Response(null, { status: response.status, headers: responseHeaders }));
      return finish(jsonResponse(response.status, response.body, responseHeaders));
    } catch (err) {
      const apiError = toApiError(err, log);
      const allow = (err as { allow?: string }).allow;
      if (shouldReport(apiError.code)) reportError(err, { requestId, route: new URL(request.url).pathname, code: apiError.code });
      return finish(jsonResponse(apiError.status, apiError.toEnvelope(), allow ? { ...cors, Allow: allow } : cors), apiError.code);
    }
  };
}

/** A route for a browser-facing endpoint: method check, CORS for FRONTEND_URL, error envelope. */
export function clientRoute(methods: string[], makeHandler: (getApp: () => App) => Handler): RouteFn {
  return toRoute(makeHandler(getApp), { methods, corsOrigin: frontendOrigin });
}

/** A route for a server-to-server endpoint (no CORS). */
export function serverRoute(methods: string[], makeHandler: (getApp: () => App) => Handler): RouteFn {
  return toRoute(makeHandler(getApp), { methods });
}

/** Maps one route function onto the HTTP method exports Next.js looks for. */
export function methodExports(route: RouteFn): { GET: RouteFn; POST: RouteFn; PATCH: RouteFn; PUT: RouteFn; DELETE: RouteFn; OPTIONS: RouteFn } {
  return { GET: route, POST: route, PATCH: route, PUT: route, DELETE: route, OPTIONS: route };
}
