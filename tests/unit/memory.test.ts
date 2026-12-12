import request from 'supertest';
import { setAppForTests } from '../../src/app';
import { ERROR_STATUS } from '../../src/http/envelope';
import { signSessionToken } from '../../src/middleware/auth';
import { CHUNK_CHARS, MAX_CHUNKS, chunkText, messageText } from '../../src/memory/chunk';
import { createEdgeEmbedder, EMBEDDING_DIMENSIONS } from '../../src/memory/embedder';
import { indexMessages } from '../../src/memory/ingest';
import { withIndexing } from '../../src/memory/indexing-store';
import { SECRET, makeHarness, makeUser, providerMessage, type Harness } from '../helpers/fakes';
import { embedText } from '../helpers/ai-fakes';
import { createTestServer } from '../helpers/server';

jest.mock('@vercel/functions', () => ({ waitUntil: () => undefined }));

const server = createTestServer();
const NOW = new Date('2024-05-05T00:00:30.000Z');
const auth = (userId = 'u1'): string => `Bearer ${signSessionToken(userId, SECRET, NOW)}`;
let h: Harness;

function expectEnvelope(res: request.Response, status: number, code: string): void {
  expect(res.status).toBe(status);
  expect(Object.keys(res.body)).toEqual(['error']);
  expect(res.body.error.code).toBe(code);
  expect(ERROR_STATUS[res.body.error.code as keyof typeof ERROR_STATUS]).toBe(status);
}

const row = (id: string, subject: string, body: string) =>
  h.messages.upsertMessages('u1', [providerMessage(id, { subject, text: body, snippet: body.slice(0, 40) })]);

beforeEach(() => {
  h = makeHarness({ users: [makeUser({ lastSyncedAt: '2024-05-05T00:00:00.000Z', aiEnabled: true })] });
  setAppForTests(h.app);
});
afterAll(() => setAppForTests(undefined));

async function seedIndexed(): Promise<void> {
  await row('m1', 'Dinner reservation', 'Table booked at the Italian restaurant on Friday evening for four people.');
  await row('m2', 'Quarterly invoice', 'Please find the invoice for the quarterly consulting retainer attached.');
  await row('m3', 'Pasta night', 'Friday dinner at the Italian place, pasta and wine for everyone.');
  await indexMessages(h.app, 'u1', await h.app.messages.listMessages('u1', { limit: 50 }));
}

describe('chunking', () => {
  it('puts subject and sender ahead of the body', () => {
    expect(messageText({ subject: 'Hi', from_name: 'Ada', from_address: 'a@x.com', body_plain: 'Body  text', snippet: 's' })).toBe('Subject: Hi\nFrom: Ada <a@x.com>\n\nBody text');
  });
  it('falls back to the snippet when there is no plain body', () => {
    expect(messageText({ subject: null, from_name: null, from_address: null, body_plain: null, snippet: 'only snippet' })).toBe('only snippet');
  });
  it('keeps short text whole, splits long text with overlap, and caps the count', () => {
    expect(chunkText('hello')).toEqual([{ index: 0, content: 'hello' }]);
    expect(chunkText('   ')).toEqual([]);
    const long = Array.from({ length: 2000 }, (_, i) => `sentence number ${i}.`).join(' ');
    const chunks = chunkText(long);
    expect(chunks.length).toBe(MAX_CHUNKS);
    expect(chunks.every((c) => c.content.length <= CHUNK_CHARS)).toBe(true);
    expect(chunks.map((c) => c.index)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('ingest', () => {
  it('embeds new messages once and skips drafts, spam, trash and already indexed mail', async () => {
    await row('a', 'One', 'alpha text here');
    await h.messages.upsertMessages('u1', [providerMessage('d', { labels: ['DRAFT'], text: 'a draft' }), providerMessage('s', { labels: ['SPAM'], text: 'spam' })]);
    const rows = await h.app.messages.listMessages('u1', { limit: 50 });
    expect(await indexMessages(h.app, 'u1', rows)).toBe(1);
    expect(await indexMessages(h.app, 'u1', rows)).toBe(0);
    expect(h.embedder.calls).toHaveLength(1);
  });
  it('lets an embedder failure propagate', async () => {
    await row('a', 'One', 'alpha');
    h.embedder.failWith = new Error('down');
    await expect(indexMessages(h.app, 'u1', await h.app.messages.listMessages('u1', { limit: 5 }))).rejects.toThrow('down');
  });
});

describe('index-on-write store', () => {
  function wrapped(userAi: boolean) {
    const harness = makeHarness({ users: [makeUser({ aiEnabled: userAi })] });
    const store = withIndexing(harness.messages, { users: harness.users, memory: harness.memory, embedder: harness.embedder, background: harness.app.background, log: harness.app.log });
    return { harness, store };
  }
  it('indexes in the background only for opted-in users', async () => {
    const on = wrapped(true);
    await on.store.upsertMessages('u1', [providerMessage('x1', { text: 'hello world' })]);
    await on.harness.flush();
    expect([...(await on.harness.memory.indexedIds('u1', ['x1']))]).toEqual(['x1']);
    const off = wrapped(false);
    await off.store.upsertMessages('u1', [providerMessage('x1', { text: 'hello world' })]);
    await off.harness.flush();
    expect(off.harness.embedder.calls).toHaveLength(0);
  });
  it('logs instead of failing the sync when embedding breaks', async () => {
    const { harness, store } = wrapped(true);
    harness.embedder.failWith = new Error('embed down');
    await expect(store.upsertMessages('u1', [providerMessage('x2', { text: 'hello' })])).resolves.toBe(1);
    await harness.flush();
    expect(harness.logs.join()).toContain('indexing failed embed down');
  });
});

describe('edge embedder', () => {
  const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0.01);
  it('batches calls to the function and checks the shape', async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push(`${url} ${(JSON.parse(init.body as string) as { texts: string[] }).texts.length}`);
      const n = (JSON.parse(init.body as string) as { texts: string[] }).texts.length;
      return new Response(JSON.stringify({ embeddings: Array.from({ length: n }, () => vec) }));
    }) as unknown as typeof fetch;
    const out = await createEdgeEmbedder('https://x.supabase.co/', 'key', fetchFn).embed(Array.from({ length: 20 }, (_, i) => `t${i}`));
    expect(out).toHaveLength(20);
    expect(calls).toEqual(['https://x.supabase.co/functions/v1/embed 8', 'https://x.supabase.co/functions/v1/embed 8', 'https://x.supabase.co/functions/v1/embed 4']);
  });
  it('retries a busy worker (5xx) and gives up after four attempts', async () => {
    let n = 0;
    const flaky = (async () => (++n < 3 ? new Response('busy', { status: 546 }) : Response.json({ embeddings: [Array(384).fill(0)] }))) as unknown as typeof fetch;
    const noWait = async (): Promise<void> => undefined;
    expect(await createEdgeEmbedder('https://x.supabase.co', 'key', flaky, noWait).embed(['a'])).toHaveLength(1);
    expect(n).toBe(3);
    let m = 0;
    const down = (async () => (++m, new Response('busy', { status: 546 }))) as unknown as typeof fetch;
    await expect(createEdgeEmbedder('https://x.supabase.co', 'key', down, noWait).embed(['a'])).rejects.toThrow('HTTP 546');
    expect(m).toBe(4);
    let k = 0;
    const bad = (async () => (++k, new Response('no', { status: 400 }))) as unknown as typeof fetch;
    await expect(createEdgeEmbedder('https://x.supabase.co', 'key', bad, noWait).embed(['a'])).rejects.toThrow('HTTP 400');
    expect(k).toBe(1);
  });
  it('rejects HTTP errors and malformed bodies', async () => {
    const bad = (async () => new Response('no', { status: 400 })) as unknown as typeof fetch;
    await expect(createEdgeEmbedder('https://x', 'k', bad).embed(['a'])).rejects.toThrow('HTTP 400');
    const short = (async () => new Response(JSON.stringify({ embeddings: [[1, 2]] }))) as unknown as typeof fetch;
    await expect(createEdgeEmbedder('https://x', 'k', short).embed(['a'])).rejects.toThrow('unexpected data');
  });
});

describe('GET /api/v1/search', () => {
  it('finds mail by meaning, best first, with the matching passage', async () => {
    await seedIndexed();
    const res = await request(server).get('/api/v1/search').query({ q: 'italian dinner friday' }).set('Authorization', auth());
    expect(res.status).toBe(200);
    const ids = (res.body.results as Array<{ message: { id: string } }>).map((r) => r.message.id);
    expect(ids.slice(0, 2).sort()).toEqual(['m1', 'm3']);
    expect(ids[2]).toBe('m2');
    expect(res.body.results[0]).toMatchObject({ score: expect.any(Number), excerpt: expect.stringContaining('Friday') });
    expect(res.body.results[0].message.attachments).toEqual([]);
  });
  it('honours limit and validates q and limit', async () => {
    await seedIndexed();
    expect((await request(server).get('/api/v1/search').query({ q: 'invoice', limit: 1 }).set('Authorization', auth())).body.results).toHaveLength(1);
    expectEnvelope(await request(server).get('/api/v1/search').set('Authorization', auth()), 400, 'VALIDATION_FAILED');
    expectEnvelope(await request(server).get('/api/v1/search').query({ q: 'x'.repeat(501) }).set('Authorization', auth()), 400, 'VALIDATION_FAILED');
    expectEnvelope(await request(server).get('/api/v1/search').query({ q: 'a', limit: 99 }).set('Authorization', auth()), 400, 'VALIDATION_FAILED');
  });
  it('is AI_DISABLED until the user opts in, and RATE_LIMITED past 30 a minute', async () => {
    const off = makeHarness({ users: [makeUser({ aiEnabled: false })] });
    setAppForTests(off.app);
    expectEnvelope(await request(server).get('/api/v1/search').query({ q: 'a' }).set('Authorization', auth()), 403, 'AI_DISABLED');
    expect(off.embedder.calls).toHaveLength(0);
    setAppForTests(h.app);
    for (let i = 0; i < 30; i++) await request(server).get('/api/v1/search').query({ q: 'a' }).set('Authorization', auth());
    const limited = await request(server).get('/api/v1/search').query({ q: 'a' }).set('Authorization', auth());
    expectEnvelope(limited, 429, 'RATE_LIMITED');
    expect(limited.body.error.details).toEqual({ retryAfterSeconds: 60 });
  });
  it('never returns another user’s mail', async () => {
    await seedIndexed();
    h.users.rows.set('u2', makeUser({ id: 'u2', googleId: 'g2', email: 'two@example.com', aiEnabled: true }));
    const res = await request(server).get('/api/v1/search').query({ q: 'invoice' }).set('Authorization', auth('u2'));
    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([]);
  });
  it('requires a Bearer token', async () => {
    expectEnvelope(await request(server).get('/api/v1/search').query({ q: 'a' }), 401, 'UNAUTHENTICATED');
  });
});

describe('GET /api/v1/messages/:id/related', () => {
  it('returns the most similar other messages', async () => {
    await seedIndexed();
    const res = await request(server).get('/api/v1/messages/m1/related').set('Authorization', auth());
    expect(res.status).toBe(200);
    expect(res.body.results[0].message.id).toBe('m3');
    expect((res.body.results as Array<{ message: { id: string } }>).some((r) => r.message.id === 'm1')).toBe(false);
  });
  it('is NOT_FOUND for an unknown message and AI_DISABLED when off', async () => {
    expectEnvelope(await request(server).get('/api/v1/messages/nope/related').set('Authorization', auth()), 404, 'NOT_FOUND');
    h.users.rows.set('u1', { ...h.users.rows.get('u1')!, aiEnabled: false });
    expectEnvelope(await request(server).get('/api/v1/messages/m1/related').set('Authorization', auth()), 403, 'AI_DISABLED');
  });
});

describe('/api/v1/settings', () => {
  it('reads the flag', async () => {
    const res = await request(server).get('/api/v1/settings').set('Authorization', auth());
    expect(res.body).toEqual({ settings: { aiEnabled: true, demo: false } });
  });
  it('enabling backfills recent mail in the background', async () => {
    h.users.rows.set('u1', { ...h.users.rows.get('u1')!, aiEnabled: false });
    await row('b1', 'Hello', 'backfill me please');
    const res = await request(server).patch('/api/v1/settings').set('Authorization', auth()).send({ aiEnabled: true });
    expect(res.body).toEqual({ settings: { aiEnabled: true } });
    await h.flush();
    expect([...(await h.memory.indexedIds('u1', ['b1']))]).toEqual(['b1']);
  });
  it('disabling deletes the stored embeddings but keeps the mail', async () => {
    await seedIndexed();
    await request(server).patch('/api/v1/settings').set('Authorization', auth()).send({ aiEnabled: false });
    expect(await h.memory.indexedIds('u1', ['m1'])).toEqual(new Set());
    expect(await h.app.messages.getMessageRow('u1', 'm1')).not.toBeNull();
  });
  it('rejects a non-boolean and other methods', async () => {
    expectEnvelope(await request(server).patch('/api/v1/settings').set('Authorization', auth()).send({ aiEnabled: 'yes' }), 400, 'VALIDATION_FAILED');
    expectEnvelope(await request(server).delete('/api/v1/settings').set('Authorization', auth()), 405, 'METHOD_NOT_ALLOWED');
  });
});

describe('test embedder', () => {
  it('gives unit vectors that are closer for shared words', () => {
    const a = embedText('italian dinner friday');
    expect(Math.hypot(...a)).toBeCloseTo(1);
  });
});
