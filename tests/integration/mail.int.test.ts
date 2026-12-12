// The Phase 2 endpoints (CONTRACT.md §4.8 to §4.13) over HTTP with the real Supabase stores; only Google is faked.
import request from 'supertest';
import { setAppForTests } from '../../src/app';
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
  const h = makeLiveApp({ googleId: user.googleId, email: user.email ?? '' });
  setAppForTests(h.app);
  return { user, h, auth: bearerFor(user.id) };
}

async function stored(userId: string, gmailId: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase().from('messages').select('*').eq('user_id', userId).eq('gmail_id', gmailId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as Record<string, unknown> | null) ?? null;
}

describe('PATCH, GET, labels and threads against live tables', () => {
  it('stars, archives and trashes a stored message and the row follows Gmail’s labels', async () => {
    const { user, h, auth } = await setup();
    const message = providerMessage('mm1', { threadId: 'tt1', labels: ['INBOX', 'UNREAD'], isRead: false });
    await h.app.messages.upsertMessages(user.id, [message]);
    h.mailbox.inbox.push(message);

    const starred = await request(server).patch('/api/v1/messages/mm1').set('Authorization', auth).send({ starred: true, read: true });
    expect(starred.status).toBe(200);
    expect(await stored(user.id, 'mm1')).toMatchObject({ is_starred: true, is_read: true });

    const trashed = await request(server).patch('/api/v1/messages/mm1').set('Authorization', auth).send({ trashed: true });
    expect(trashed.body.message.labelIds).toContain('TRASH');
    expect(trashed.body.message.labelIds).not.toContain('INBOX');
    expect((await stored(user.id, 'mm1'))?.label_ids).toEqual(expect.arrayContaining(['TRASH']));

    const got = await request(server).get('/api/v1/messages/mm1').set('Authorization', auth);
    expect(got.body.message).toMatchObject({ id: 'mm1', attachments: [], draftId: null });
  });

  it('returns a thread oldest first and never another user’s thread', async () => {
    const { user, h, auth } = await setup();
    await h.app.messages.upsertMessages(user.id, [
      providerMessage('t-b', { threadId: 'thr', receivedAt: '2024-02-02T00:00:00.000Z' }),
      providerMessage('t-a', { threadId: 'thr', receivedAt: '2024-02-01T00:00:00.000Z' }),
    ]);
    const res = await request(server).get('/api/v1/threads/thr').set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body.messages.map((m: { id: string }) => m.id)).toEqual(['t-a', 't-b']);

    const other = await setup();
    expect((await request(server).get('/api/v1/threads/thr').set('Authorization', other.auth)).status).toBe(404);
  });

  it('lists labels from Gmail', async () => {
    const { h, auth } = await setup();
    h.mailbox.labels = [{ id: 'INBOX', name: 'INBOX', kind: 'system', messagesTotal: 1, messagesUnread: 1, threadsTotal: 1, threadsUnread: 1 }];
    const res = await request(server).get('/api/v1/labels').set('Authorization', auth);
    expect(res.body.labels).toHaveLength(1);
  });
});

describe('drafts against live tables', () => {
  it('creates, edits, sends and deletes drafts; draft_id survives a sync upsert and the unique index holds', async () => {
    const { user, h, auth } = await setup();

    const created = await request(server).post('/api/v1/drafts').set('Authorization', auth).send({ to: ['a@example.com'], subject: 'Plan', text: 'v1' });
    expect(created.status).toBe(201);
    const { draftId, message } = created.body.draft as { draftId: string; message: { id: string } };
    expect(await stored(user.id, message.id)).toMatchObject({ draft_id: draftId, subject: 'Plan' });

    // A sync write of the same message must not clear draft_id.
    const synced = providerMessage(message.id, { labels: ['DRAFT'], isRead: true, subject: 'Plan' });
    await h.app.messages.upsertMessages(user.id, [synced]);
    expect(await stored(user.id, message.id)).toMatchObject({ draft_id: draftId });

    const edited = await request(server).patch(`/api/v1/drafts/${draftId}`).set('Authorization', auth).send({ text: 'v2' });
    expect(edited.status).toBe(200);
    const newId = (edited.body.draft as { message: { id: string } }).message.id;
    expect(newId).not.toBe(message.id);
    expect(await stored(user.id, message.id)).toBeNull();
    expect(await stored(user.id, newId)).toMatchObject({ draft_id: draftId, body_plain: 'v2', subject: 'Plan' });

    const sent = await request(server).post(`/api/v1/drafts/${draftId}/send`).set('Authorization', auth);
    expect(sent.status).toBe(200);
    expect(await stored(user.id, newId)).toBeNull();
    expect(await stored(user.id, (sent.body.message as { id: string }).id)).toMatchObject({ draft_id: null });

    const second = await request(server).post('/api/v1/drafts').set('Authorization', auth).send({ to: ['b@example.com'], text: 'x' });
    const secondId = (second.body.draft as { draftId: string }).draftId;
    expect((await request(server).delete(`/api/v1/drafts/${secondId}`).set('Authorization', auth)).status).toBe(204);
    expect((await request(server).delete(`/api/v1/drafts/${secondId}`).set('Authorization', auth)).status).toBe(404);
  });
});
