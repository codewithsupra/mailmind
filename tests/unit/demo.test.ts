import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp, setAppForTests } from '../../src/app';
import { buildCorpus, DEMO_PERSONA } from '../../src/demo/corpus';
import { createDemoMailbox, isDemoUser } from '../../src/demo/mailbox';
import { DEMO_TTL_MS, withoutDemoAccounts } from '../../src/demo/sessions';
import { ERROR_STATUS } from '../../src/http/envelope';
import { signSessionToken } from '../../src/middleware/auth';
import { ProviderError } from '../../src/providers/errors';
import { DEFAULT_DEMO_TOKEN_BUDGET } from '../../src/routes/ai';
import { DEMO_SESSIONS_PER_HOUR } from '../../src/routes/demo';
import { FakeMessages, SECRET, makeHarness, makeUser, type Harness } from '../helpers/fakes';
import { createTestServer } from '../helpers/server';

jest.mock('@vercel/functions', () => ({ waitUntil: () => undefined }));

const server = createTestServer();
const NOW = new Date('2024-05-05T00:00:30.000Z');
let h: Harness;

const demoUser = makeUser({ id: 'd1', googleId: 'demo:abc', email: 'demo-abc@demo.invalid', aiEnabled: true, historyId: '0', lastSyncedAt: '2024-05-05T00:00:00.000Z' });
const auth = (id: string): string => `Bearer ${signSessionToken(id, SECRET, NOW)}`;

function expectEnvelope(res: request.Response, status: number, code: string): void {
  expect(res.status).toBe(status);
  expect(Object.keys(res.body)).toEqual(['error']);
  expect(res.body.error.code).toBe(code);
  expect(ERROR_STATUS[res.body.error.code as keyof typeof ERROR_STATUS]).toBe(status);
}

beforeEach(() => {
  h = makeHarness({ users: [makeUser({ lastSyncedAt: '2024-05-05T00:00:00.000Z' }), demoUser] });
  setAppForTests(h.app);
});
afterAll(() => setAppForTests(undefined));

describe('corpus', () => {
  const base = new Date('2026-01-01T12:00:00.000Z');
  const corpus = buildCorpus(base);

  it('is about 200 distinct messages across many threads, newest first', () => {
    expect(corpus.length).toBeGreaterThanOrEqual(190);
    expect(corpus.length).toBeLessThanOrEqual(240);
    expect(new Set(corpus.map((m) => m.id)).size).toBe(corpus.length);
    expect(new Set(corpus.map((m) => m.threadId)).size).toBeGreaterThan(100);
    const times = corpus.map((m) => Date.parse(m.receivedAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(times[0]).toBeLessThanOrEqual(base.getTime());
  });

  it('is deterministic and never addresses a real domain', () => {
    expect(buildCorpus(base)).toEqual(corpus);
    for (const m of corpus) {
      for (const a of [...(m.from ? [m.from] : []), ...m.to]) expect(a.email).toMatch(/@(example\.com|[a-z0-9.-]+\.example|demo\.invalid)$/);
    }
  });

  it('has an inbox, sent mail, unread and starred mail, and the demo labels', () => {
    expect(corpus.some((m) => m.labels.includes('INBOX'))).toBe(true);
    expect(corpus.some((m) => m.labels.includes('SENT') && m.from?.email === DEMO_PERSONA.email)).toBe(true);
    expect(corpus.filter((m) => !m.isRead).length).toBeGreaterThan(5);
    expect(corpus.some((m) => m.isStarred)).toBe(true);
    for (const l of ['Label_work', 'Label_travel', 'Label_personal']) expect(corpus.some((m) => m.labels.includes(l))).toBe(true);
    expect(corpus.every((m) => m.isRead === !m.labels.includes('UNREAD'))).toBe(true);
  });
});

describe('demo mailbox', () => {
  let store: FakeMessages;
  const box = () => createDemoMailbox('d1', store, () => NOW);
  beforeEach(async () => {
    store = new FakeMessages();
    await store.upsertMessages('d1', buildCorpus(NOW));
  });

  it('marks read and unread and stars, in the stored copy only', async () => {
    const unread = (await store.listMessages('d1', { limit: 500 })).find((r) => !r.is_read);
    if (!unread) throw new Error('corpus has no unread mail');
    const [read] = await box().setReadState([unread.gmail_id], true);
    expect(read).toMatchObject({ id: unread.gmail_id, isRead: true });
    expect((await store.getMessageRow('d1', unread.gmail_id))?.is_read).toBe(true);
    const [starred] = await box().modifyLabels([unread.gmail_id], { add: ['STARRED'] });
    expect(starred.labels).toContain('STARRED');
    expect((await store.getMessageRow('d1', unread.gmail_id))?.is_starred).toBe(true);
  });

  it('rejects ids it does not know', async () => {
    await expect(box().setReadState(['nope'], true)).rejects.toMatchObject({ kind: 'invalid_request' });
    await expect(box().modifyLabels(['nope'], { add: ['STARRED'] })).rejects.toBeInstanceOf(ProviderError);
  });

  it('"sends" locally: the message is SENT from the persona and nothing leaves', async () => {
    const sent = await box().sendMessage({ to: ['someone@example.com'], subject: 'Hello', text: 'Hi there' });
    expect(sent.labels).toEqual(['SENT']);
    expect(sent.from?.email).toBe(DEMO_PERSONA.email);
    expect(sent.to).toEqual([{ name: null, email: 'someone@example.com' }]);
    expect(sent.id).toMatch(/^demo-sent-/);
  });

  it('creates, updates and sends a draft', async () => {
    const created = await box().createDraft({ to: ['a@example.com'], subject: 'Draft', text: 'one' });
    expect(created.message.labels).toEqual(['DRAFT']);
    const updated = await box().updateDraft(created.draftId, { to: ['a@example.com'], subject: 'Draft', text: 'two' });
    expect(updated.draftId).toBe(created.draftId);
    expect(updated.message.id).not.toBe(created.message.id);
    await store.upsertMessages('d1', [updated.message]);
    await store.setDraftId('d1', updated.message.id, updated.draftId);
    const sent = await box().sendDraft(created.draftId);
    expect(sent).toMatchObject({ labels: ['SENT'], text: 'two', subject: 'Draft' });
    await expect(box().sendDraft('missing')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('counts labels from the stored mail, including the demo labels', async () => {
    const labels = await box().listLabels();
    const inbox = labels.find((l) => l.id === 'INBOX');
    const rows = await store.listMessages('d1', { limit: 500 });
    expect(inbox?.messagesTotal).toBe(rows.filter((r) => r.label_ids.includes('INBOX')).length);
    expect(inbox?.messagesUnread).toBe(rows.filter((r) => r.label_ids.includes('INBOX') && !r.is_read).length);
    expect(labels.filter((l) => l.kind === 'user').map((l) => l.name)).toEqual(['Work', 'Travel', 'Personal']);
  });

  it('has nothing to sync and no attachments', async () => {
    expect(await box().getSyncCursor()).toBe('0');
    expect((await box().listMessages({ limit: 10 })).items).toEqual([]);
    expect(await box().listChanges('0')).toEqual({ added: [], changed: [], deleted: [], nextSyncCursor: '0' });
    await expect(box().getAttachment('m', 'a')).rejects.toMatchObject({ kind: 'not_found' });
  });
});

describe('which mailbox an account gets', () => {
  it('demo accounts get the database-only mailbox; the app never builds a Gmail client for them', async () => {
    process.env.SUPABASE_URL ??= 'http://127.0.0.1:1';
    process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'k';
    const app = createApp({ ...h.app.config });
    const mailbox = app.openMailbox({ ...demoUser });
    expect(await mailbox.getSyncCursor()).toBe('0');
    expect(isDemoUser(demoUser)).toBe(true);
    expect(isDemoUser(makeUser())).toBe(false);
  });
});

describe('POST /api/v1/demo/session', () => {
  it('needs no sign-in and returns a token for the new demo account', async () => {
    const res = await request(server).post('/api/v1/demo/session');
    expect(res.status).toBe(201);
    expect(res.body.expiresInSeconds).toBe(DEMO_TTL_MS / 1000);
    const claims = jwt.decode(res.body.token) as { sub: string; iat: number; exp: number };
    expect(claims.sub).toBe('demo-user-1');
    expect(claims.exp - claims.iat).toBe(24 * 60 * 60); // the token dies with the account
    expect(h.demo.created).toEqual(['demo-user-1']);
    // The same token also arrives as an HttpOnly cookie that lasts as long as the account.
    const cookie = String(([] as string[]).concat(res.headers['set-cookie'] as unknown as string[])[0]);
    expect(cookie).toContain(`mailmind_session=${res.body.token}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Max-Age=86400');
  });

  it('reports DEMO_UNAVAILABLE when the template mailbox was never seeded', async () => {
    h.demo.template = null;
    expectEnvelope(await request(server).post('/api/v1/demo/session'), 503, 'DEMO_UNAVAILABLE');
    expect(h.demo.created).toEqual([]);
  });

  it('limits how many sessions anyone can start per hour', async () => {
    for (let i = 0; i < DEMO_SESSIONS_PER_HOUR; i++) expect((await request(server).post('/api/v1/demo/session')).status).toBe(201);
    const res = await request(server).post('/api/v1/demo/session');
    expectEnvelope(res, 429, 'RATE_LIMITED');
    expect(res.body.error.details.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('only answers POST', async () => {
    expect((await request(server).get('/api/v1/demo/session')).status).toBe(405);
  });
});

describe('demo accounts in the API', () => {
  it('settings say the account is a demo; a real account is not', async () => {
    const demo = await request(server).get('/api/v1/settings').set('Authorization', auth('d1'));
    expect(demo.body.settings).toEqual({ aiEnabled: true, demo: true });
    const real = await request(server).get('/api/v1/settings').set('Authorization', auth('u1'));
    expect(real.body.settings.demo).toBe(false);
  });

  it('refuses file uploads (DEMO_RESTRICTED)', async () => {
    const res = await request(server).post('/api/v1/attachments').set('Authorization', auth('d1')).send({ filename: 'a.txt', sizeBytes: 10 });
    expectEnvelope(res, 403, 'DEMO_RESTRICTED');
  });

  it('gives a demo account a small AI budget, and a real account the normal one', async () => {
    h.limits.tokens.set('d1', DEFAULT_DEMO_TOKEN_BUDGET);
    h.limits.tokens.set('u1', DEFAULT_DEMO_TOKEN_BUDGET);
    h.users.rows.set('u1', makeUser({ lastSyncedAt: '2024-05-05T00:00:00.000Z', aiEnabled: true }));
    const demo = await request(server).post('/api/v1/ai/digest').set('Authorization', auth('d1')).send({});
    expectEnvelope(demo, 429, 'AI_BUDGET_EXCEEDED');
    expect(demo.body.error.details.dailyTokens).toBe(DEFAULT_DEMO_TOKEN_BUDGET);
    const real = await request(server).post('/api/v1/ai/digest').set('Authorization', auth('u1')).send({});
    expect(real.body.error?.code).not.toBe('AI_BUDGET_EXCEEDED');
  });
});

describe('cron', () => {
  const call = () => request(server).get('/api/cron/renew-watch').set('Authorization', 'Bearer cron-secret');

  it('deletes demo accounts older than 24 hours and reports how many', async () => {
    h.demo.purgeResult = 3;
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.body.demoPurged).toBe(3);
    expect(h.demo.purges).toHaveLength(1);
    expect(h.demo.purges[0].getTime()).toBe(h.now.value.getTime() - DEMO_TTL_MS);
  });

  it('keeps going when the cleanup fails', async () => {
    h.demo.purgeExpired = async () => {
      throw new Error('db down');
    };
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.body.demoPurged).toBe(0);
    expect(h.logs.join(' ')).toContain('demo cleanup failed');
  });

  it('never renews a Gmail watch or syncs a demo account', async () => {
    const users = withoutDemoAccounts(h.users);
    expect((await users.listUsersNeedingWatchRenewal('2999-01-01T00:00:00.000Z')).map((u) => u.id)).toEqual(['u1']);
    expect((await users.listUsersNeedingSync('2999-01-01T00:00:00.000Z')).map((u) => u.id)).toEqual(['u1']);
    h.users.rows.set('d1', demoUser);
    await call();
    expect(h.mailbox.calls.some((c) => String(c).includes('d1'))).toBe(false);
  });
});
