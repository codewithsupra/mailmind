import request from 'supertest';
import { setAppForTests } from '../../src/app';
import { sessionCookie, signSessionToken } from '../../src/middleware/auth';
import { SECRET, makeHarness, makeUser, type Harness } from '../helpers/fakes';
import { createTestServer } from '../helpers/server';

jest.mock('@vercel/functions', () => ({ waitUntil: () => undefined }));

const server = createTestServer();
const token = (id = 'u1'): string => signSessionToken(id, SECRET, new Date());
const cookie = (t: string = token()): string => `mailmind_session=${t}`;
let h: Harness;

beforeEach(() => {
  h = makeHarness({ users: [makeUser({ lastSyncedAt: new Date().toISOString() })] });
  setAppForTests(h.app);
});
afterAll(() => setAppForTests(undefined));

describe('cookie sessions', () => {
  it('the cookie is HttpOnly, SameSite=Lax, site-wide, and Secure only on https', () => {
    expect(sessionCookie('abc', 60, true)).toBe('mailmind_session=abc; HttpOnly; SameSite=Lax; Path=/; Max-Age=60; Secure');
    expect(sessionCookie('abc', 60, false)).toBe('mailmind_session=abc; HttpOnly; SameSite=Lax; Path=/; Max-Age=60');
  });

  it('authenticates a read with the cookie alone', async () => {
    const res = await request(server).get('/api/v1/settings').set('Cookie', cookie());
    expect(res.status).toBe(200);
  });

  it('refuses a data-changing request that has the cookie but not the CSRF header', async () => {
    const res = await request(server).patch('/api/v1/settings').set('Cookie', cookie()).send({ aiEnabled: true });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    const wrong = await request(server).patch('/api/v1/settings').set('Cookie', cookie()).set('X-Requested-With', 'XMLHttpRequest').send({ aiEnabled: true });
    expect(wrong.status).toBe(401);
  });

  it('accepts the same request once the CSRF header is present', async () => {
    const res = await request(server).patch('/api/v1/settings').set('Cookie', cookie()).set('X-Requested-With', 'mailmind').send({ aiEnabled: true });
    expect(res.status).toBe(200);
  });

  it('still accepts a Bearer token without the CSRF header, and Bearer wins over a bad cookie', async () => {
    const res = await request(server).patch('/api/v1/settings').set('Authorization', `Bearer ${token()}`).send({ aiEnabled: true });
    expect(res.status).toBe(200);
    const both = await request(server).get('/api/v1/settings').set('Authorization', `Bearer ${token()}`).set('Cookie', cookie('garbage'));
    expect(both.status).toBe(200);
  });

  it('rejects a forged, expired or missing cookie', async () => {
    expect((await request(server).get('/api/v1/settings').set('Cookie', cookie('garbage'))).status).toBe(401);
    const old = signSessionToken('u1', SECRET, new Date('2020-01-01T00:00:00Z'));
    expect((await request(server).get('/api/v1/settings').set('Cookie', cookie(old))).status).toBe(401);
    expect((await request(server).get('/api/v1/settings')).status).toBe(401);
    const other = signSessionToken('u1', 'a-different-secret-entirely-xxxxxxxxxx', new Date());
    expect((await request(server).get('/api/v1/settings').set('Cookie', cookie(other))).status).toBe(401);
  });

  it('finds the session among other cookies', async () => {
    const res = await request(server).get('/api/v1/settings').set('Cookie', `theme=dark; ${cookie()}; other=1`);
    expect(res.status).toBe(200);
  });

  it('logout clears the cookie and needs no session', async () => {
    const res = await request(server).post('/api/v1/auth/logout');
    expect(res.status).toBe(204);
    const set = String(([] as string[]).concat(res.headers['set-cookie'] as unknown as string[])[0]);
    expect(set).toMatch(/^mailmind_session=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0/);
    expect((await request(server).get('/api/v1/auth/logout')).status).toBe(405);
  });
});
