import request from 'supertest';
import { setAppForTests } from '../../src/app';
import { ERROR_STATUS } from '../../src/http/envelope';
import { signSessionToken } from '../../src/middleware/auth';
import { ProviderError } from '../../src/providers/errors';
import { createGmailDraft, deleteGmailDraft, sendGmailDraft, updateGmailDraft, type GmailDraftsApi } from '../../src/providers/gmail/drafts';
import { extractAttachments } from '../../src/providers/gmail/messages';
import { buildMimeMessage } from '../../src/providers/gmail/mime';
import { SECRET, makeHarness, makeUser, type Harness } from '../helpers/fakes';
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

beforeEach(() => {
  h = makeHarness();
  setAppForTests(h.app);
});
afterAll(() => setAppForTests(undefined));

const create = (body: unknown, auth = bearer()) => request(server).post('/api/v1/drafts').set('Authorization', auth).send(body as object);

describe('POST /api/v1/drafts', () => {
  it('saves the draft in Gmail, stores it with its draft id and returns 201', async () => {
    const res = await create({ to: ['a@example.com'], subject: 'Hi', text: 'Body' });
    expect(res.status).toBe(201);
    expect(res.body.draft.draftId).toBe('dr1');
    expect(res.body.draft.message).toMatchObject({ id: 'dm1', subject: 'Hi', draftId: 'dr1', labelIds: ['DRAFT'] });
    expect(h.messages.rows.get('u1:dm1')?.draft_id).toBe('dr1');
  });

  it('accepts an empty draft: every field is optional', async () => {
    expect((await create({})).status).toBe(201);
  });

  it.each([
    [{ to: ['not-an-email'] }, 'to'],
    [{ cc: 'a@example.com' }, 'cc'],
    [{ subject: 'a\nb' }, 'subject'],
    [{ text: 5 }, 'text'],
    [{ inReplyTo: '<x@y>' }, 'inReplyTo'],
  ])('rejects %j naming %s', async (body, field) => {
    const res = await create(body);
    expectEnvelope(res, 400, 'VALIDATION_FAILED');
    expect(Object.keys(res.body.error.details.fields)).toContain(field);
    expect(h.mailbox.calls).toEqual([]);
  });

  it('rejects a non-object body and a missing token', async () => {
    expectEnvelope(await create([1]), 400, 'VALIDATION_FAILED');
    expectEnvelope(await request(server).post('/api/v1/drafts').send({}), 401, 'UNAUTHENTICATED');
  });

  it.each([
    [new ProviderError('token_revoked', 'x'), 401, 'GMAIL_TOKEN_REVOKED'],
    [new ProviderError('rate_limited', 'x'), 429, 'GMAIL_RATE_LIMITED'],
    [new ProviderError('upstream', 'x'), 502, 'GMAIL_UPSTREAM_ERROR'],
  ])('maps Gmail failure %#', async (failure, status, code) => {
    h.mailbox.failWith = failure;
    expectEnvelope(await create({ to: ['a@example.com'] }), status, code);
    expect(h.messages.rows.size).toBe(0);
  });
});

describe('PATCH /api/v1/drafts/:id', () => {
  const patch = (id: string, body: unknown, userId = 'u1') => request(server).patch(`/api/v1/drafts/${id}`).set('Authorization', bearer(userId)).send(body as object);

  it('changes the given fields, keeps the rest, and moves the stored row to the new message id', async () => {
    await create({ to: ['a@example.com'], subject: 'Old', text: 'Body' });
    const res = await patch('dr1', { subject: 'New' });
    expect(res.status).toBe(200);
    expect(res.body.draft.draftId).toBe('dr1');
    expect(res.body.draft.message).toMatchObject({ id: 'dm2', subject: 'New', draftId: 'dr1' });
    expect(res.body.draft.message.to).toEqual([{ name: null, email: 'a@example.com' }]);
    expect(res.body.draft.message.text).toBe('Body');
    expect(h.messages.rows.has('u1:dm1')).toBe(false);
    expect(h.messages.rows.get('u1:dm2')?.draft_id).toBe('dr1');
  });

  it('is NOT_FOUND for an unknown draft and for another user’s draft', async () => {
    h.users.rows.set('u2', makeUser({ id: 'u2', googleId: 'g2' }));
    await create({ to: ['a@example.com'] });
    expectEnvelope(await patch('nope', { subject: 'x' }), 404, 'NOT_FOUND');
    expectEnvelope(await patch('dr1', { subject: 'x' }, 'u2'), 404, 'NOT_FOUND');
  });

  it('rejects an invalid field without calling Gmail', async () => {
    await create({ to: ['a@example.com'] });
    h.mailbox.calls.length = 0;
    expectEnvelope(await patch('dr1', { to: ['bad'] }), 400, 'VALIDATION_FAILED');
    expect(h.mailbox.calls).toEqual([]);
  });

  it('forgets the stored copy when the draft is gone in Gmail and reports NOT_FOUND', async () => {
    await create({ to: ['a@example.com'] });
    h.mailbox.drafts?.clear();
    expectEnvelope(await patch('dr1', { subject: 'x' }), 404, 'NOT_FOUND');
    expect(h.messages.rows.size).toBe(0);
  });
});

describe('DELETE /api/v1/drafts/:id', () => {
  const del = (id: string, userId = 'u1') => request(server).delete(`/api/v1/drafts/${id}`).set('Authorization', bearer(userId));

  it('deletes the Gmail draft and the stored copy and answers 204', async () => {
    await create({ to: ['a@example.com'] });
    const res = await del('dr1');
    expect(res.status).toBe(204);
    expect(h.mailbox.drafts?.size).toBe(0);
    expect(h.messages.rows.size).toBe(0);
  });

  it('still clears the stored copy when Gmail already lost the draft', async () => {
    await create({ to: ['a@example.com'] });
    h.mailbox.drafts?.clear();
    expect((await del('dr1')).status).toBe(204);
    expect(h.messages.rows.size).toBe(0);
  });

  it('is NOT_FOUND for an unknown draft', async () => {
    expectEnvelope(await del('nope'), 404, 'NOT_FOUND');
  });
});

describe('POST /api/v1/drafts/:id/send', () => {
  const send = (id: string, userId = 'u1') => request(server).post(`/api/v1/drafts/${id}/send`).set('Authorization', bearer(userId));

  it('sends the draft, drops the draft row and stores the sent message', async () => {
    await create({ to: ['a@example.com'], subject: 'Hi', text: 'Body' });
    const res = await send('dr1');
    expect(res.status).toBe(200);
    expect(res.body.message).toMatchObject({ id: 'sent-dm1', labelIds: ['SENT'] });
    expect(h.messages.rows.has('u1:dm1')).toBe(false);
    expect(h.messages.rows.get('u1:sent-dm1')).toMatchObject({ draft_id: null });
  });

  it('refuses to send a draft with no recipient or no body, without calling Gmail to send', async () => {
    await create({ subject: 'Only a subject' });
    const res = await send('dr1');
    expectEnvelope(res, 400, 'VALIDATION_FAILED');
    expect(Object.keys(res.body.error.details.fields).sort()).toEqual(['body', 'to']);
    expect(h.mailbox.calls).not.toContain('sendDraft');
  });

  it('is NOT_FOUND for an unknown draft', async () => {
    expectEnvelope(await send('nope'), 404, 'NOT_FOUND');
  });

  it('keeps the stored draft when Gmail fails to send', async () => {
    await create({ to: ['a@example.com'], text: 'Body' });
    h.mailbox.failWith = new ProviderError('rate_limited', 'x');
    expectEnvelope(await send('dr1'), 429, 'GMAIL_RATE_LIMITED');
    expect(h.messages.rows.get('u1:dm1')?.draft_id).toBe('dr1');
  });
});

describe('Gmail drafts module', () => {
  function api(): { api: GmailDraftsApi; calls: unknown[] } {
    const calls: unknown[] = [];
    const gmailMessage = (id: string) => ({ id, threadId: 't1', historyId: '9', internalDate: '1700000000000', labelIds: ['DRAFT'], payload: { headers: [{ name: 'Subject', value: 'S' }] } });
    return {
      calls,
      api: {
        users: {
          drafts: {
            create: async (p) => (calls.push(['create', p.requestBody.message.threadId]), { data: { id: 'd1', message: { id: 'm1' } } }),
            update: async (p) => (calls.push(['update', p.id]), { data: { id: p.id, message: { id: 'm2' } } }),
            delete: async (p) => void calls.push(['delete', p.id]),
            send: async (p) => (calls.push(['send', p.requestBody.id]), { data: { id: 'sent1' } }),
          },
          messages: { get: async (p) => ({ data: gmailMessage(p.id) }) },
        },
      },
    };
  }

  it('creates, updates, deletes and sends through the matching Gmail calls', async () => {
    const { api: a, calls } = api();
    expect((await createGmailDraft(a, { to: ['a@b.co'], threadId: 't1' })).draftId).toBe('d1');
    expect((await updateGmailDraft(a, 'd1', {})).message.id).toBe('m2');
    await deleteGmailDraft(a, 'd1');
    expect((await sendGmailDraft(a, 'd1')).id).toBe('sent1');
    expect(calls).toEqual([['create', 't1'], ['update', 'd1'], ['delete', 'd1'], ['send', 'd1']]);
  });

  it('maps a missing thread on create to not_found and a Google 404 on delete to not_found', async () => {
    const { api: a } = api();
    a.users.drafts.create = () => Promise.reject({ code: 400, message: 'bad thread' });
    await expect(createGmailDraft(a, { threadId: 'nope' })).rejects.toMatchObject({ kind: 'not_found' });
    a.users.drafts.delete = () => Promise.reject({ code: 404, message: 'gone' });
    await expect(deleteGmailDraft(a, 'x')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('flags a send that cannot be read back so the caller never retries it', async () => {
    const { api: a } = api();
    a.users.messages.get = () => Promise.reject({ code: 500, message: 'boom' });
    await expect(sendGmailDraft(a, 'd1')).rejects.toThrow(/do not retry/);
  });
});

describe('MIME for drafts and attachment extraction', () => {
  it('omits the To header when a draft has no recipient', () => {
    const mime = buildMimeMessage({ subject: 'S', text: 'T' });
    expect(mime).not.toMatch(/^To:/m);
    expect(mime).toMatch(/^Subject: S/m);
  });

  it('lists only parts with a filename and an attachment id, at any depth', () => {
    const found = extractAttachments({
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/plain', body: { data: 'aGk' } },
        { mimeType: 'multipart/related', parts: [{ mimeType: 'image/png', filename: 'a.png', body: { attachmentId: 'att1', size: 10 } }] },
        { mimeType: 'application/pdf', filename: '', body: { attachmentId: 'ignored' } },
        { mimeType: 'application/pdf', filename: '=?UTF-8?B?w6kucGRm?=', body: { attachmentId: 'att2', size: 20 } },
      ],
    });
    expect(found).toEqual([
      { id: 'att1', filename: 'a.png', mimeType: 'image/png', sizeBytes: 10 },
      { id: 'att2', filename: 'é.pdf', mimeType: 'application/pdf', sizeBytes: 20 },
    ]);
  });
});
