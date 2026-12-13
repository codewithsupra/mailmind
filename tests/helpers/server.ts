import http from 'node:http';
import type { RouteContext, RouteFn } from '../../src/http/next';
import * as callback from '../../app/api/v1/auth/google/callback/route';
import * as logout from '../../app/api/v1/auth/logout/route';
import * as start from '../../app/api/v1/auth/google/start/route';
import * as googleIndex from '../../app/api/v1/auth/google/route';
import * as list from '../../app/api/v1/messages/route';
import * as read from '../../app/api/v1/messages/[id]/read/route';
import * as send from '../../app/api/v1/messages/send/route';
import * as batchRead from '../../app/api/v1/messages/read/route';
import * as unread from '../../app/api/v1/messages/[id]/unread/route';
import * as batchUnread from '../../app/api/v1/messages/unread/route';
import * as getMessage from '../../app/api/v1/messages/[id]/route';
import * as messageLabels from '../../app/api/v1/messages/[id]/labels/route';
import * as thread from '../../app/api/v1/threads/[threadId]/route';
import * as labels from '../../app/api/v1/labels/route';
import * as drafts from '../../app/api/v1/drafts/route';
import * as draftItem from '../../app/api/v1/drafts/[id]/route';
import * as draftSend from '../../app/api/v1/drafts/[id]/send/route';
import * as attachmentUpload from '../../app/api/v1/attachments/route';
import * as attachmentDownload from '../../app/api/v1/messages/[id]/attachments/[attachmentId]/route';
import * as settingsRoute from '../../app/api/v1/settings/route';
import * as searchRoute from '../../app/api/v1/search/route';
import * as relatedRoute from '../../app/api/v1/messages/[id]/related/route';
import * as aiChat from '../../app/api/v1/ai/chat/route';
import * as ai0 from '../../app/api/v1/ai/ask/route';
import * as ai1 from '../../app/api/v1/ai/triage/route';
import * as ai2 from '../../app/api/v1/ai/digest/route';
import * as ai3 from '../../app/api/v1/threads/[threadId]/summary/route';
import * as ai4 from '../../app/api/v1/messages/[id]/draft-reply/route';
import * as demoSession from '../../app/api/v1/demo/session/route';
import * as webhook from '../../app/webhook/gmail/route';
import * as renewWatch from '../../app/api/cron/renew-watch/route';

type RouteModule = Record<string, unknown>;

interface Route {
  pattern: RegExp;
  params: string[];
  module: RouteModule;
}

// Mirrors the Next.js file-system routing under app/. Each module is the real route file, so the tests
// exercise the production adapter (Request in, Response out), not a copy of it.
const ROUTES: Route[] = [
  { pattern: /^\/api\/v1\/auth\/logout$/, params: [], module: logout },
  { pattern: /^\/api\/v1\/auth\/google\/start$/, params: [], module: start },
  { pattern: /^\/api\/v1\/auth\/google$/, params: [], module: googleIndex },
  { pattern: /^\/api\/v1\/auth\/google\/callback$/, params: [], module: callback },
  { pattern: /^\/api\/v1\/messages$/, params: [], module: list },
  { pattern: /^\/api\/v1\/messages\/send$/, params: [], module: send },
  { pattern: /^\/api\/v1\/messages\/read$/, params: [], module: batchRead },
  { pattern: /^\/api\/v1\/messages\/unread$/, params: [], module: batchUnread },
  { pattern: /^\/api\/v1\/messages\/([^/]+)\/unread$/, params: ['id'], module: unread },
  { pattern: /^\/api\/v1\/messages\/([^/]+)\/read$/, params: ['id'], module: read },
  { pattern: /^\/api\/v1\/messages\/([^/]+)\/labels$/, params: ['id'], module: messageLabels },
  { pattern: /^\/api\/v1\/messages\/([^/]+)$/, params: ['id'], module: getMessage },
  { pattern: /^\/api\/v1\/threads\/([^/]+)$/, params: ['threadId'], module: thread },
  { pattern: /^\/api\/v1\/labels$/, params: [], module: labels },
  { pattern: /^\/api\/v1\/drafts$/, params: [], module: drafts },
  { pattern: /^\/api\/v1\/drafts\/([^/]+)\/send$/, params: ['id'], module: draftSend },
  { pattern: /^\/api\/v1\/drafts\/([^/]+)$/, params: ['id'], module: draftItem },
  { pattern: /^\/api\/v1\/attachments$/, params: [], module: attachmentUpload },
  { pattern: /^\/api\/v1\/messages\/([^/]+)\/attachments\/([^/]+)$/, params: ['id', 'attachmentId'], module: attachmentDownload },
  { pattern: /^\/api\/v1\/settings$/, params: [], module: settingsRoute },
  { pattern: /^\/api\/v1\/search$/, params: [], module: searchRoute },
  { pattern: /^\/api\/v1\/messages\/([^/]+)\/related$/, params: ['id'], module: relatedRoute },
  { pattern: /^\/api\/v1\/ai\/ask$/, params: [], module: ai0 },
  { pattern: /^\/api\/v1\/ai\/chat$/, params: [], module: aiChat },
  { pattern: /^\/api\/v1\/ai\/triage$/, params: [], module: ai1 },
  { pattern: /^\/api\/v1\/ai\/digest$/, params: [], module: ai2 },
  { pattern: /^\/api\/v1\/threads\/([^/]+)\/summary$/, params: ['threadId'], module: ai3 },
  { pattern: /^\/api\/v1\/messages\/([^/]+)\/draft-reply$/, params: ['id'], module: ai4 },
  { pattern: /^\/api\/v1\/demo\/session$/, params: [], module: demoSession },
  { pattern: /^\/webhook\/gmail$/, params: [], module: webhook },
  { pattern: /^\/api\/cron\/renew-watch$/, params: [], module: renewWatch },
];

/** An http.Server that serves the real app/ route handlers the way Next.js would (Request in, Response out). */
export function createTestServer(): http.Server {
  return http.createServer((incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', 'http://localhost');
    const route = ROUTES.find((r) => r.pattern.test(url.pathname));
    if (!route) {
      outgoing.statusCode = 404;
      outgoing.end();
      return;
    }
    const chunks: Buffer[] = [];
    incoming.on('data', (c: Buffer) => chunks.push(c));
    incoming.on('end', () => {
      void (async () => {
        const method = (incoming.method ?? 'GET').toUpperCase();
        const handler = route.module[method] as RouteFn | undefined;
        if (!handler) {
          // Next.js answers a method with no export itself, with an empty 405.
          outgoing.statusCode = 405;
          outgoing.end();
          return;
        }
        const match = route.pattern.exec(url.pathname);
        const params: Record<string, string> = {};
        route.params.forEach((name, i) => {
          params[name] = decodeURIComponent(match?.[i + 1] ?? '');
        });
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
        }
        const body = Buffer.concat(chunks);
        const request = new Request(url, { method, headers, body: method === 'GET' || method === 'HEAD' || body.length === 0 ? undefined : body });
        const context: RouteContext = { params: Promise.resolve(params) };
        const response = await handler(request, context);
        outgoing.statusCode = response.status;
        response.headers.forEach((value, name) => outgoing.setHeader(name, value));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      })();
    });
  });
}
