import request from 'supertest';
import { setAppForTests } from '../../src/app';
import { ERROR_STATUS } from '../../src/http/envelope';
import { signSessionToken } from '../../src/middleware/auth';
import { ProviderError } from '../../src/providers/errors';
import { labelChangeForFlags } from '../../src/routes/message-actions';
import { SECRET, makeHarness, makeUser, providerMessage, type Harness } from '../helpers/fakes';
import { createTestServer } from '../helpers/server';

jest.mock('@vercel/functions', () => ({ waitUntil: () => undefined }));

const server = createTestServer();
let h: Harness;
const NOW = new Date('2024-05-05T00:00:30.000Z');
const bearer = (userId = 'u1'): string => `Bearer ${signSessionToken(userId, SECRET, NOW)}`;

function expectEnvelope(res: request.Response, status: number, code: string): void {
  expect(res.status).toBe(status);
  expect(Object.keys(res.body)).toEqual(['error']);
  expect(res.body.error.code).toBe(code);
  expect(ERROR_STATUS[res.body.error.code as keyof typeof ERROR_STATUS]).toBe(status);
}

/** Stores a message locally and mirrors it in the fake Gmail mailbox, so label changes start from its real labels. */
async function seed(id: string, overrides: Partial<ReturnType<typeof providerMessage>> = {}, userId = 'u1'): Promise<void> {
  const message = providerMessage(id, { labels: ['INBOX', 'UNREAD'], isRead: false, ...overrides });
  await h.messages.upsertMessages(userId, [message]);
  h.mailbox.inbox.push(message);
}

beforeEach(() => {
  h = makeHarness();
  setAppForTests(h.app);
});
afterAll(() => setAppForTests(undefined));

describe('labelChangeForFlags', () => {
  it.each([
    [{ read: true }, { add: [], remove: ['UNREAD'] }],
    [{ read: false }, { add: ['UNREAD'], remove: [] }],
    [{ starred: true }, { add: ['STARRED'], remove: [] }],
    [{ starred: false }, { add: [], remove: ['STARRED'] }],
    [{ archived: true }, { add: [], remove: ['INBOX'] }],
    [{ archived: false }, { add: ['INBOX'], remove: [] }],
    [{ trashed: true }, { add: ['TRASH'], remove: ['INBOX'] }],
    [{ trashed: false }, { add: ['INBOX'], remove: ['TRASH'] }],
    [{ trashed: false, archived: true }, { add: [], remove: ['INBOX', 'TRASH'] }],
    [{ archived: false, trashed: true }, { add: ['TRASH'], remove: ['INBOX'] }],
  ])('maps %j to %j', (flags, expected) => {
    const change = labelChangeForFlags(flags);
    expect({ add: [...(change.add ?? [])].sort(), remove: [...(change.remove ?? [])].sort() }).toEqual({
      add: [...expected.add].sort(),
      remove: [...expected.remove].sort(),
    });
  });
});

describe('GET /api/v1/messages/:id', () => {
  const get = (id: string, auth = bearer()) => request(server).get(`/api/v1/messages/${id}`).set('Authorization', auth);

  it('returns the stored message without calling Gmail', async () => {
    await seed('m1', { subject: 'Hello' });
    const res = await get('m1');
    expect(res.status).toBe(200);
    expect(res.body.message).toMatchObject({ id: 'm1', subject: 'Hello' });
    expect(h.mailbox.calls).toEqual([]);
  });

  it('is NOT_FOUND for an unknown id and for another user’s message', async () => {
    h.users.rows.set('u2', makeUser({ id: 'u2', googleId: 'g2' }));
    await seed('m1', {}, 'u2');
    expectEnvelope(await get('m1'), 404, 'NOT_FOUND');
    expectEnvelope(await get('nope'), 404, 'NOT_FOUND');
  });

  it('requires a Bearer token', async () => {
    expectEnvelope(await request(server).get('/api/v1/messages/m1'), 401, 'UNAUTHENTICATED');
  });
});

describe('PATCH /api/v1/messages/:id', () => {
  const patch = (id: string, body: unknown, auth = bearer()) => request(server).patch(`/api/v1/messages/${id}`).set('Authorization', auth).send(body as object);

  it('stars a message: Gmail gets the label change and the stored row follows', async () => {
    await seed('m1');
    const res = await patch('m1', { starred: true });
    expect(res.status).toBe(200);
    expect(res.body.message.labelIds).toEqual(expect.arrayContaining(['INBOX', 'STARRED']));
    expect(h.mailbox.modified).toEqual([{ ids: ['m1'], add: ['STARRED'], remove: [] }]);
    expect(h.messages.rows.get('u1:m1')).toMatchObject({ is_starred: true });
  });

  it('archives (removes INBOX) and trashes (adds TRASH, removes INBOX) in one call', async () => {
    await seed('m1');
    const archived = await patch('m1', { archived: true });
    expect(archived.body.message.labelIds).not.toContain('INBOX');
    await seed('m2');
    const trashed = await patch('m2', { trashed: true, read: true });
    expect(trashed.body.message.labelIds).toEqual(expect.arrayContaining(['TRASH']));
    expect(trashed.body.message.labelIds).not.toContain('INBOX');
    expect(trashed.body.message.isRead).toBe(true);
  });

  it('is idempotent', async () => {
    await seed('m1');
    expect((await patch('m1', { read: true })).status).toBe(200);
    expect((await patch('m1', { read: true })).body.message.isRead).toBe(true);
  });

  it.each([
    [{}, 'body'],
    [{ read: 'yes' }, 'read'],
    [{ starred: 1 }, 'starred'],
    [[], 'body'],
  ])('rejects %j as VALIDATION_FAILED naming %s', async (body, field) => {
    await seed('m1');
    const res = await patch('m1', body);
    expectEnvelope(res, 400, 'VALIDATION_FAILED');
    expect(Object.keys(res.body.error.details.fields)).toContain(field);
    expect(h.mailbox.calls).toEqual([]);
  });

  it('is NOT_FOUND for an unknown id without calling Gmail', async () => {
    expectEnvelope(await patch('nope', { read: true }), 404, 'NOT_FOUND');
    expect(h.mailbox.calls).toEqual([]);
  });

  it('requires a Bearer token', async () => {
    expectEnvelope(await request(server).patch('/api/v1/messages/m1').send({ read: true }), 401, 'UNAUTHENTICATED');
  });

  it.each([
    [new ProviderError('token_revoked', 'x'), 401, 'GMAIL_TOKEN_REVOKED'],
    [new ProviderError('rate_limited', 'x'), 429, 'GMAIL_RATE_LIMITED'],
    [new ProviderError('upstream', 'x'), 502, 'GMAIL_UPSTREAM_ERROR'],
    [new ProviderError('not_found', 'x'), 404, 'NOT_FOUND'],
  ])('maps Gmail failure %# and leaves the stored row unchanged', async (failure, status, code) => {
    await seed('m1');
    h.mailbox.failWith = failure;
    expectEnvelope(await patch('m1', { starred: true }), status, code);
    expect(h.messages.rows.get('u1:m1')?.is_starred).toBe(false);
  });
});

describe('POST and DELETE /api/v1/messages/:id/labels', () => {
  const send = (method: 'post' | 'delete', id: string, body: unknown) =>
    request(server)[method](`/api/v1/messages/${id}/labels`).set('Authorization', bearer()).send(body as object);

  it('adds and removes a label', async () => {
    await seed('m1');
    const added = await send('post', 'm1', { labelId: 'Label_7' });
    expect(added.status).toBe(200);
    expect(added.body.message.labelIds).toContain('Label_7');
    expect(h.mailbox.modified.at(-1)).toEqual({ ids: ['m1'], add: ['Label_7'], remove: [] });
    const removed = await send('delete', 'm1', { labelId: 'INBOX' });
    expect(removed.body.message.labelIds).not.toContain('INBOX');
  });

  it.each([[{}], [{ labelId: 5 }], [{ labelId: '' }], [{ labelId: 'a;b' }], [{ labelId: 'x'.repeat(101) }]])('rejects %j', async (body) => {
    await seed('m1');
    const res = await send('post', 'm1', body);
    expectEnvelope(res, 400, 'VALIDATION_FAILED');
    expect(res.body.error.details.fields).toHaveProperty('labelId');
  });

  it('reports a label Gmail does not know as VALIDATION_FAILED', async () => {
    await seed('m1');
    h.mailbox.failWith = new ProviderError('invalid_request', 'Invalid label');
    const res = await send('post', 'm1', { labelId: 'Label_404' });
    expectEnvelope(res, 400, 'VALIDATION_FAILED');
  });

  it('is NOT_FOUND for an unknown message', async () => {
    expectEnvelope(await send('post', 'nope', { labelId: 'Label_1' }), 404, 'NOT_FOUND');
  });
});

describe('GET /api/v1/threads/:threadId', () => {
  const get = (id: string, auth = bearer()) => request(server).get(`/api/v1/threads/${id}`).set('Authorization', auth);

  it('returns every stored message of the thread, oldest first', async () => {
    await h.messages.upsertMessages('u1', [
      providerMessage('b', { threadId: 't1', receivedAt: '2024-01-02T00:00:00.000Z' }),
      providerMessage('a', { threadId: 't1', receivedAt: '2024-01-01T00:00:00.000Z' }),
      providerMessage('c', { threadId: 't2', receivedAt: '2024-01-03T00:00:00.000Z' }),
    ]);
    const res = await get('t1');
    expect(res.status).toBe(200);
    expect(res.body.threadId).toBe('t1');
    expect(res.body.messages.map((m: { id: string }) => m.id)).toEqual(['a', 'b']);
  });

  it('is NOT_FOUND for an unknown thread and never shows another user’s thread', async () => {
    h.users.rows.set('u2', makeUser({ id: 'u2', googleId: 'g2' }));
    await h.messages.upsertMessages('u2', [providerMessage('x', { threadId: 't9' })]);
    expectEnvelope(await get('t9'), 404, 'NOT_FOUND');
  });

  it('requires a Bearer token', async () => {
    expectEnvelope(await request(server).get('/api/v1/threads/t1'), 401, 'UNAUTHENTICATED');
  });
});

describe('GET /api/v1/labels', () => {
  const get = (auth = bearer()) => request(server).get('/api/v1/labels').set('Authorization', auth);

  it('returns the label catalogue with counts', async () => {
    h.mailbox.labels = [{ id: 'INBOX', name: 'INBOX', kind: 'system', messagesTotal: 10, messagesUnread: 3, threadsTotal: 8, threadsUnread: 2 }];
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.labels).toEqual(h.mailbox.labels);
  });

  it('requires a Bearer token', async () => {
    expectEnvelope(await request(server).get('/api/v1/labels'), 401, 'UNAUTHENTICATED');
  });

  it('maps a revoked token', async () => {
    h.mailbox.failWith = new ProviderError('token_revoked', 'x');
    expectEnvelope(await get(), 401, 'GMAIL_TOKEN_REVOKED');
  });
});
