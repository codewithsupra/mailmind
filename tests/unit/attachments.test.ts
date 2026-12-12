import request from 'supertest';
import { setAppForTests } from '../../src/app';
import { ERROR_STATUS } from '../../src/http/envelope';
import { signSessionToken } from '../../src/middleware/auth';
import { getGmailAttachment } from '../../src/providers/gmail/attachments';
import { buildMimeMessage } from '../../src/providers/gmail/mime';
import { ProviderError } from '../../src/providers/errors';
import { safeFilename } from '../../src/storage/attachments';
import { SECRET, makeHarness, providerMessage, type Harness } from '../helpers/fakes';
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

/** Registers an uploaded file the way a client PUT to the signed URL would. */
async function upload(filename: string, content: string, mimeType = 'text/plain'): Promise<string> {
  const res = await request(server).post('/api/v1/attachments').set('Authorization', bearer()).send({ filename, sizeBytes: content.length });
  expect(res.status).toBe(201);
  const id = res.body.attachmentId as string;
  h.attachments.files.set(`u1:${id}`, { filename, mimeType, data: Buffer.from(content) });
  return id;
}

describe('POST /api/v1/attachments', () => {
  it('returns an attachment id and a signed upload URL', async () => {
    const res = await request(server).post('/api/v1/attachments').set('Authorization', bearer()).send({ filename: 'plan.pdf', sizeBytes: 1000 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ uploadUrl: expect.stringContaining('https://'), expiresInSeconds: 7200 });
    expect(res.body.attachmentId).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.attachments.tickets).toEqual([{ userId: 'u1', filename: 'plan.pdf' }]);
  });

  it.each([[{}], [{ filename: '', sizeBytes: 5 }], [{ filename: 'a', sizeBytes: 0 }], [{ filename: 'a', sizeBytes: 1.5 }], [{ filename: 'a', sizeBytes: 'big' }]])('rejects %j', async (body) => {
    expectEnvelope(await request(server).post('/api/v1/attachments').set('Authorization', bearer()).send(body), 400, 'VALIDATION_FAILED');
  });

  it('rejects a file over 25 MB with ATTACHMENT_TOO_LARGE', async () => {
    const res = await request(server).post('/api/v1/attachments').set('Authorization', bearer()).send({ filename: 'huge.bin', sizeBytes: 26 * 1024 * 1024 });
    expectEnvelope(res, 413, 'ATTACHMENT_TOO_LARGE');
  });

  it('requires a Bearer token', async () => {
    expectEnvelope(await request(server).post('/api/v1/attachments').send({ filename: 'a', sizeBytes: 1 }), 401, 'UNAUTHENTICATED');
  });
});

describe('sending with attachmentIds', () => {
  it('attaches the uploaded files to the outgoing message', async () => {
    const id = await upload('notes.txt', 'hello file');
    const res = await request(server).post('/api/v1/messages/send').set('Authorization', bearer()).send({ to: ['a@example.com'], subject: 'S', text: 'T', attachmentIds: [id] });
    expect(res.status).toBe(201);
    expect(h.mailbox.sent[0].attachments).toEqual([{ filename: 'notes.txt', mimeType: 'text/plain', data: Buffer.from('hello file') }]);
  });

  it.each([
    ['not an array', 'x', 'must be an array'],
    ['unknown id', ['00000000-0000-4000-8000-0000000000ff'], 'unknown attachment'],
    ['non-id strings', ['../etc'], 'only attachment ids'],
    ['too many', Array.from({ length: 11 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`), 'at most 10'],
  ])('rejects %s', async (_name, attachmentIds, message) => {
    const res = await request(server).post('/api/v1/messages/send').set('Authorization', bearer()).send({ to: ['a@example.com'], subject: 'S', text: 'T', attachmentIds });
    expectEnvelope(res, 400, 'VALIDATION_FAILED');
    expect(res.body.error.details.fields.attachmentIds).toContain(message);
    expect(h.mailbox.sent).toHaveLength(0);
  });

  it('rejects the same id twice and a total over 18 MB', async () => {
    const id = await upload('a.txt', 'x');
    const dup = await request(server).post('/api/v1/messages/send').set('Authorization', bearer()).send({ to: ['a@example.com'], subject: 'S', text: 'T', attachmentIds: [id, id] });
    expect(dup.body.error.details.fields.attachmentIds).toContain('duplicates');
    const big = await upload('big.bin', 'y');
    h.attachments.files.set(`u1:${big}`, { filename: 'big.bin', mimeType: 'application/octet-stream', data: Buffer.alloc(19 * 1024 * 1024) });
    const over = await request(server).post('/api/v1/messages/send').set('Authorization', bearer()).send({ to: ['a@example.com'], subject: 'S', text: 'T', attachmentIds: [big] });
    expect(over.body.error.details.fields.attachmentIds).toContain('18 MB');
  });

  it('never reads another user’s upload', async () => {
    const id = await upload('mine.txt', 'x');
    h.attachments.files.set(`u2:${id}`, h.attachments.files.get(`u1:${id}`)!);
    h.attachments.files.delete(`u1:${id}`);
    const res = await request(server).post('/api/v1/messages/send').set('Authorization', bearer()).send({ to: ['a@example.com'], subject: 'S', text: 'T', attachmentIds: [id] });
    expectEnvelope(res, 400, 'VALIDATION_FAILED');
  });
});

describe('drafts with attachments', () => {
  it('keeps the attachments of a draft across an edit that does not mention them', async () => {
    const id = await upload('a.txt', 'file body');
    const created = await request(server).post('/api/v1/drafts').set('Authorization', bearer()).send({ to: ['a@example.com'], text: 'v1', attachmentIds: [id] });
    expect(created.status).toBe(201);
    // Gmail now reports the attachment on the stored draft message; the edit must read it back and re-attach it.
    const draftMessageId = created.body.draft.message.id as string;
    const row = h.messages.rows.get(`u1:${draftMessageId}`)!;
    h.messages.rows.set(`u1:${draftMessageId}`, { ...row, attachments: [{ id: 'gm-att', filename: 'a.txt', mimeType: 'text/plain', sizeBytes: 9 }] });
    h.mailbox.attachmentData = { [`${draftMessageId}:gm-att`]: Buffer.from('file body') };
    const edited = await request(server).patch(`/api/v1/drafts/${created.body.draft.draftId}`).set('Authorization', bearer()).send({ text: 'v2' });
    expect(edited.status).toBe(200);
    expect(h.mailbox.calls).toContain('getAttachment');
  });
});

describe('GET /api/v1/messages/:id/attachments/:attachmentId', () => {
  async function seedWithAttachment(size = 12): Promise<void> {
    await h.messages.upsertMessages('u1', [providerMessage('m1', { attachments: [{ id: 'att1', filename: 'Résumé "v2".pdf', mimeType: 'application/pdf', sizeBytes: size }] })]);
    h.mailbox.attachmentData = { 'm1:att1': Buffer.from('%PDF-bytes') };
  }
  const get = (id: string, att: string) => request(server).get(`/api/v1/messages/${id}/attachments/${att}`).set('Authorization', bearer());

  it('streams the bytes with safe download headers', async () => {
    await seedWithAttachment();
    const res = await get('m1', 'att1').buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect((res.body as Buffer).toString()).toBe('%PDF-bytes');
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toContain('attachment;');
    expect(res.headers['content-disposition']).toContain("filename*=UTF-8''R%C3%A9sum%C3%A9%20%22v2%22.pdf");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
  });

  it('is NOT_FOUND for an unknown message or an attachment id the message does not have', async () => {
    await seedWithAttachment();
    expectEnvelope(await get('nope', 'att1'), 404, 'NOT_FOUND');
    expectEnvelope(await get('m1', 'other'), 404, 'NOT_FOUND');
    expect(h.mailbox.calls).toEqual([]);
  });

  it('refuses attachments over 4 MB with ATTACHMENT_TOO_LARGE, without downloading', async () => {
    await seedWithAttachment(5_000_000);
    const res = await get('m1', 'att1');
    expectEnvelope(res, 413, 'ATTACHMENT_TOO_LARGE');
    expect(res.body.error.details).toMatchObject({ maxBytes: 4_000_000 });
    expect(h.mailbox.calls).toEqual([]);
  });

  it('maps Gmail failures', async () => {
    await seedWithAttachment();
    h.mailbox.failWith = new ProviderError('token_revoked', 'x');
    expectEnvelope(await get('m1', 'att1'), 401, 'GMAIL_TOKEN_REVOKED');
  });
});

describe('MIME and helpers', () => {
  it('wraps the body and attachments in multipart/mixed with base64 parts', () => {
    const mime = buildMimeMessage({
      to: ['a@example.com'],
      subject: 'S',
      text: 'Hello',
      html: '<p>Hello</p>',
      attachments: [{ filename: 'a "b".txt', mimeType: 'text/plain', data: Buffer.from('attached') }],
    });
    expect(mime).toMatch(/Content-Type: multipart\/mixed; boundary="=_vibemail_mixed_/);
    expect(mime).toContain('multipart/alternative');
    expect(mime).toContain('Content-Disposition: attachment; filename="a _b_.txt"');
    expect(mime).toContain(Buffer.from('attached').toString('base64'));
    expect(mime.match(/--=_vibemail_mixed_[0-9a-f]+--/g)).toHaveLength(1);
  });

  it('builds the plain single-body message when there are no attachments', () => {
    const mime = buildMimeMessage({ to: ['a@example.com'], subject: 'S', text: 'Hello' });
    expect(mime).not.toContain('multipart');
    expect(mime).toMatch(/Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n/);
  });

  it('sanitises filenames for storage paths', () => {
    expect(safeFilename('../../etc/passwd')).toBe('.._.._etc_passwd');
    expect(safeFilename('..')).toBe('file');
    expect(safeFilename('  ')).toBe('file');
    expect(safeFilename('a"b\nc.txt')).toBe('a_b_c.txt');
  });

  it('decodes a Gmail attachment and maps its failures', async () => {
    const ok = { users: { messages: { attachments: { get: async () => ({ data: { data: Buffer.from('bytes').toString('base64url') } }) } } } };
    expect((await getGmailAttachment(ok, 'm', 'a')).toString()).toBe('bytes');
    const empty = { users: { messages: { attachments: { get: async () => ({ data: {} }) } } } };
    await expect(getGmailAttachment(empty, 'm', 'a')).rejects.toMatchObject({ kind: 'upstream' });
    const gone = { users: { messages: { attachments: { get: () => Promise.reject({ code: 404, message: 'gone' }) } } } };
    await expect(getGmailAttachment(gone, 'm', 'a')).rejects.toMatchObject({ kind: 'not_found' });
  });
});
