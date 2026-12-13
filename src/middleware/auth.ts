import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { ApiError } from '../http/envelope';
import type { Handler, HttpRequest, HttpResponse } from '../http/types';

export const SESSION_SECONDS = 7 * 24 * 60 * 60;
const STATE_SECONDS = 10 * 60;

function secondsSince1970(now: Date): number {
  return Math.floor(now.getTime() / 1000);
}

/** The session JWT (A1): HS256, `sub` = users.id, 7 days. */
export function signSessionToken(userId: string, secret: string, now: Date = new Date(), ttlSeconds: number = SESSION_SECONDS): string {
  const iat = secondsSince1970(now);
  return jwt.sign({ sub: userId, iat, exp: iat + ttlSeconds }, secret, { algorithm: 'HS256' });
}

export const SESSION_COOKIE = 'mailmind_session';
/** Sent by the app on every request. A cross-site page cannot add it without a CORS preflight, which is refused. */
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'mailmind';

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

function cookieValue(req: HttpRequest, name: string): string | undefined {
  for (const part of (first(req.headers.cookie) ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return undefined;
}

/**
 * The Set-Cookie value for a session: HttpOnly (page scripts cannot read it), SameSite=Lax (not sent on cross-site
 * POSTs), Secure except for http://localhost development, scoped to the whole site.
 */
export function sessionCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

export function clearedSessionCookie(secure: boolean): string {
  return sessionCookie('', 0, secure);
}

/**
 * Verifies the caller. A Bearer token (API clients, tests) is accepted as before. Otherwise the session cookie is used,
 * and then any request that changes data must also carry the CSRF header. Every failure is UNAUTHENTICATED.
 */
export function authenticate(req: HttpRequest, secret: string, now: Date = new Date()): { userId: string } {
  const unauthenticated = new ApiError('UNAUTHENTICATED', 'A valid session is required.');
  const header = first(req.headers.authorization);
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;
  let token = match?.[1];
  if (!token) {
    token = cookieValue(req, SESSION_COOKIE);
    const safeMethod = req.method === 'GET' || req.method === 'HEAD';
    if (token && !safeMethod && first(req.headers[CSRF_HEADER]) !== CSRF_VALUE) throw unauthenticated;
  }
  if (!token) throw unauthenticated;
  try {
    const payload = jwt.verify(token, secret, { algorithms: ['HS256'], clockTimestamp: secondsSince1970(now) });
    if (typeof payload === 'string' || typeof payload.sub !== 'string' || payload.sub === '') throw unauthenticated;
    return { userId: payload.sub };
  } catch {
    throw unauthenticated;
  }
}

export type AuthedHandler = (req: HttpRequest, ctx: { userId: string }) => Promise<HttpResponse>;

/** JWT middleware: runs the handler only for a valid Bearer token. */
export function withAuth(secret: () => string, handler: AuthedHandler, now: () => Date = () => new Date()): Handler {
  return async (req) => handler(req, authenticate(req, secret(), now()));
}

/** The short-lived signed `state` for the OAuth round trip (10 minutes, purpose-tagged so it is not a session token). */
export function signOAuthState(secret: string, now: Date = new Date()): string {
  const iat = secondsSince1970(now);
  return jwt.sign({ purpose: 'oauth_state', nonce: randomBytes(12).toString('hex'), iat, exp: iat + STATE_SECONDS }, secret, {
    algorithm: 'HS256',
  });
}

export function verifyOAuthState(state: string | undefined, secret: string, now: Date = new Date()): void {
  const mismatch = new ApiError('OAUTH_STATE_MISMATCH', 'The sign-in state is missing, expired or invalid.');
  if (!state) throw mismatch;
  try {
    const payload = jwt.verify(state, secret, { algorithms: ['HS256'], clockTimestamp: secondsSince1970(now) });
    if (typeof payload === 'string' || payload.purpose !== 'oauth_state') throw mismatch;
  } catch {
    throw mismatch;
  }
}
