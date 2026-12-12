import { ProviderError } from '../../src/providers/errors';
import { listGmailLabels, type GmailLabelsApi } from '../../src/providers/gmail/labels';
import { modifyGmailLabels, type GmailModifyApi } from '../../src/providers/gmail/read-state';

function labelsApi(): GmailLabelsApi {
  const catalogue = [
    { id: 'Label_2', name: 'Work', type: 'user' },
    { id: 'CATEGORY_PROMOTIONS', name: 'CATEGORY_PROMOTIONS', type: 'system' },
    { id: 'INBOX', name: 'INBOX', type: 'system' },
    { id: 'Label_1', name: 'Alpha', type: 'user' },
    { id: 'TRASH', name: 'TRASH', type: 'system' },
  ];
  return {
    users: {
      labels: {
        list: async () => ({ data: { labels: catalogue } }),
        get: async ({ id }) => ({ data: { id, name: catalogue.find((l) => l.id === id)?.name, messagesTotal: 10, messagesUnread: 4, threadsTotal: 8, threadsUnread: 3 } }),
      },
    },
  };
}

describe('listGmailLabels', () => {
  it('hides Gmail category labels, orders system labels first then user labels by name, and carries the counts', async () => {
    const labels = await listGmailLabels(labelsApi());
    expect(labels.map((l) => l.id)).toEqual(['INBOX', 'TRASH', 'Label_1', 'Label_2']);
    expect(labels[0]).toEqual({ id: 'INBOX', name: 'INBOX', kind: 'system', messagesTotal: 10, messagesUnread: 4, threadsTotal: 8, threadsUnread: 3 });
    expect(labels[2].kind).toBe('user');
  });

  it('maps a Google failure to a ProviderError', async () => {
    const api = labelsApi();
    api.users.labels.list = () => Promise.reject({ code: 401, message: 'bad token' });
    await expect(listGmailLabels(api)).rejects.toMatchObject({ kind: 'token_revoked' });
  });
});

describe('modifyGmailLabels', () => {
  function modifyApi(calls: unknown[]): GmailModifyApi {
    return {
      users: {
        messages: {
          modify: async (p) => {
            calls.push(['modify', p.id, p.requestBody]);
            return { data: { id: p.id, labelIds: ['INBOX', 'STARRED'] } };
          },
          batchModify: async (p) => {
            calls.push(['batchModify', p.requestBody]);
            return {};
          },
          get: async (p) => ({ data: { id: p.id, labelIds: ['INBOX'] } }),
        },
      },
    };
  }

  it('uses messages.modify for one id and sends only the non-empty sides', async () => {
    const calls: unknown[] = [];
    const [result] = await modifyGmailLabels(modifyApi(calls), ['a'], { add: ['STARRED'], remove: [] });
    expect(calls).toEqual([['modify', 'a', { addLabelIds: ['STARRED'] }]]);
    expect(result).toEqual({ id: 'a', labels: ['INBOX', 'STARRED'], isRead: true });
  });

  it('uses batchModify for several ids and reads each message back', async () => {
    const calls: unknown[] = [];
    const results = await modifyGmailLabels(modifyApi(calls), ['a', 'b'], { remove: ['INBOX'] });
    expect(calls).toEqual([['batchModify', { ids: ['a', 'b'], removeLabelIds: ['INBOX'] }]]);
    expect(results.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('does nothing for no ids and maps Google errors', async () => {
    expect(await modifyGmailLabels(modifyApi([]), [], { add: ['X'] })).toEqual([]);
    const api = modifyApi([]);
    api.users.messages.modify = () => Promise.reject({ code: 400, message: 'Invalid label' });
    await expect(modifyGmailLabels(api, ['a'], { add: ['nope'] })).rejects.toBeInstanceOf(ProviderError);
    await expect(modifyGmailLabels(api, ['a'], { add: ['nope'] })).rejects.toMatchObject({ kind: 'invalid_request' });
  });
});
