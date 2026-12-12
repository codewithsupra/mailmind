// Memory layer SQL (CONTRACT.md §4.15): pgvector search, related, rate limits and the token budget on a real Postgres.
import request from 'supertest';
import { setAppForTests } from '../../src/app';
import { indexMessages } from '../../src/memory/ingest';
import { providerMessage } from '../helpers/fakes';
import { createTestServer } from '../helpers/server';
import { bearerFor, cleanupTestData, insertUser, makeLiveApp, supabase, type LiveHarness } from './helpers/live';
import type { UserRecord } from '../../src/db/users';

jest.mock('@vercel/functions', () => ({ waitUntil: () => undefined }));

const server = createTestServer();
afterAll(async () => {
  setAppForTests(undefined);
  await cleanupTestData();
});

async function setup(): Promise<{ user: UserRecord; h: LiveHarness; auth: string }> {
  const user = await insertUser({});
  await supabase().from('users').update({ ai_enabled: true }).eq('id', user.id);
  const h = makeLiveApp({ googleId: user.googleId, email: user.email ?? '' });
  setAppForTests(h.app);
  return { user, h, auth: bearerFor(user.id) };
}

async function seed(user: UserRecord, h: LiveHarness): Promise<void> {
  await h.app.messages.upsertMessages(user.id, [
    providerMessage('s1', { subject: 'Dinner reservation', text: 'Table booked at the Italian restaurant on Friday evening for four people.' }),
    providerMessage('s2', { subject: 'Quarterly invoice', text: 'Please find the invoice for the quarterly consulting retainer attached.' }),
    providerMessage('s3', { subject: 'Pasta night', text: 'Friday dinner at the Italian place, pasta and wine for everyone.' }),
  ]);
  await indexMessages(h.app, user.id, await h.app.messages.listMessages(user.id, { limit: 20 }));
}

describe('pgvector search', () => {
  it('ranks by meaning through the real match_messages function', async () => {
    const { user, h, auth } = await setup();
    await seed(user, h);
    const res = await request(server).get('/api/v1/search').query({ q: 'italian dinner friday' }).set('Authorization', auth);
    expect(res.status).toBe(200);
    const ids = (res.body.results as Array<{ message: { id: string } }>).map((r) => r.message.id);
    expect(ids.slice(0, 2).sort()).toEqual(['s1', 's3']);
    expect(ids[2]).toBe('s2');
  });

  it('finds related mail and excludes the message itself', async () => {
    const { user, h, auth } = await setup();
    await seed(user, h);
    const res = await request(server).get('/api/v1/messages/s1/related').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body.results[0].message.id).toBe('s3');
    expect((res.body.results as Array<{ message: { id: string } }>).map((r) => r.message.id)).not.toContain('s1');
  });

  it('keeps users apart', async () => {
    const a = await setup();
    await seed(a.user, a.h);
    const b = await setup();
    const res = await request(server).get('/api/v1/search').query({ q: 'invoice' }).set('Authorization', b.auth);
    expect(res.body.results).toEqual([]);
  });

  it('deletes chunks when the message is deleted or AI is switched off', async () => {
    const { user, h, auth } = await setup();
    await seed(user, h);
    await h.app.messages.deleteMessages(user.id, ['s2']);
    expect([...(await h.app.memory.indexedIds(user.id, ['s1', 's2', 's3']))].sort()).toEqual(['s1', 's3']);
    const off = await request(server).patch('/api/v1/settings').set('Authorization', auth).send({ aiEnabled: false });
    expect(off.status).toBe(200);
    expect(await h.app.memory.indexedIds(user.id, ['s1', 's3'])).toEqual(new Set());
    const { data } = await supabase().from('users').select('ai_enabled').eq('id', user.id).single();
    expect(data).toEqual({ ai_enabled: false });
  });

  it('replaces a message’s chunks instead of duplicating them', async () => {
    const { user, h } = await setup();
    await seed(user, h);
    const v = (await h.embedder.embed(['replacement']))[0];
    await h.app.memory.saveChunks(user.id, 's1', [{ index: 0, content: 'replacement', embedding: v }]);
    const { count } = await supabase().from('message_chunks').select('*', { count: 'exact', head: true }).eq('user_id', user.id).eq('gmail_id', 's1');
    expect(count).toBe(1);
  });
});

describe('rate limits and token budget', () => {
  it('counts hits per window and reports when the limit is passed', async () => {
    const { user, h } = await setup();
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await h.app.limits.hit(user.id, 'probe', 3, 3600));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0]);
    expect(results[3].retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect((await h.app.limits.hit(user.id, 'other', 3, 3600)).allowed).toBe(true);
  });

  it('adds up tokens per day', async () => {
    const { user, h } = await setup();
    expect(await h.app.limits.tokensUsedToday(user.id)).toBe(0);
    expect(await h.app.limits.addTokens(user.id, 120)).toBe(120);
    expect(await h.app.limits.addTokens(user.id, 30)).toBe(150);
    expect(await h.app.limits.tokensUsedToday(user.id)).toBe(150);
  });

  it('answers 429 RATE_LIMITED from the real limiter', async () => {
    const { user, h, auth } = await setup();
    await seed(user, h);
    for (let i = 0; i < 30; i++) await request(server).get('/api/v1/search').query({ q: 'a' }).set('Authorization', auth);
    const res = await request(server).get('/api/v1/search').query({ q: 'a' }).set('Authorization', auth);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });
});
