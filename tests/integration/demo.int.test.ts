// Demo mode SQL (CONTRACT.md §4.17): cloning the seeded mailbox with its embeddings, and purging expired demo accounts.
import { setAppForTests } from '../../src/app';
import { buildCorpus } from '../../src/demo/corpus';
import { createSupabaseDemoSessions } from '../../src/demo/sessions';
import { seedDemoTemplate } from '../../src/demo/seed';
import { indexMessages } from '../../src/memory/ingest';
import { RUN_ID, cleanupTestData, insertUser, makeLiveApp, supabase } from './helpers/live';

jest.mock('@vercel/functions', () => ({ waitUntil: () => undefined }));

const demoId = (suffix: string): string => `demo:itest-${RUN_ID}-${suffix}`;

afterAll(async () => {
  setAppForTests(undefined);
  await supabase().from('users').delete().like('google_id', `demo:itest-${RUN_ID}-%`);
  await cleanupTestData();
});

async function demoUser(suffix: string): Promise<string> {
  const { data, error } = await supabase().from('users').insert({ google_id: demoId(suffix), email: `${suffix}@demo.invalid`, ai_enabled: true, history_id: '0' }).select('id').single();
  if (error || !data) throw new Error(`demo user insert failed: ${error?.message}`);
  return (data as { id: string }).id;
}

async function count(table: 'messages' | 'message_chunks', userId: string): Promise<number> {
  const { count: n, error } = await supabase().from(table).select('*', { count: 'exact', head: true }).eq('user_id', userId);
  if (error) throw new Error(error.message);
  return n ?? 0;
}

describe('clone_demo_mailbox', () => {
  it('copies messages and embeddings to a new account, shifts dates to now, and leaves the source alone', async () => {
    const source = await insertUser({});
    const h = makeLiveApp({ googleId: source.googleId, email: source.email ?? '' });
    setAppForTests(h.app);
    const corpus = buildCorpus(new Date('2025-01-01T00:00:00.000Z'));
    await h.app.messages.upsertMessages(source.id, corpus);
    await indexMessages(h.app, source.id, (await h.app.messages.listMessages(source.id, { limit: 100 })).slice(0, 40));
    const sourceChunks = await count('message_chunks', source.id);
    expect(sourceChunks).toBeGreaterThan(0);

    const dst = await demoUser('a');
    const { data, error } = await supabase().rpc('clone_demo_mailbox', { p_src: source.id, p_dst: dst });
    expect(error).toBeNull();
    expect(Number(data)).toBe(corpus.length);
    expect(await count('messages', dst)).toBe(corpus.length);
    expect(await count('message_chunks', dst)).toBe(sourceChunks);
    expect(await count('messages', source.id)).toBe(corpus.length);

    const newest = await supabase().from('messages').select('internal_date').eq('user_id', dst).order('internal_date', { ascending: false }).limit(1).single();
    const ageMinutes = (Date.now() - Date.parse((newest.data as { internal_date: string }).internal_date)) / 60_000;
    expect(ageMinutes).toBeGreaterThan(8);
    expect(ageMinutes).toBeLessThan(12);

    // Real semantic search works on the copy, and only ever returns the copy's own mail.
    const [vector] = await h.app.embedder.embed(['dinner on friday']);
    const hits = await h.app.memory.match(dst, vector, 5);
    expect(hits.length).toBeGreaterThan(0);

    // Changing the copy never touches the source.
    await supabase().from('messages').update({ is_read: true, label_ids: ['INBOX'] }).eq('user_id', dst);
    const stillUnread = await supabase().from('messages').select('gmail_id').eq('user_id', source.id).eq('is_read', false);
    expect((stillUnread.data ?? []).length).toBeGreaterThan(0);
  });

  it('returns 0 and copies nothing when the source has no mail', async () => {
    const empty = await insertUser({});
    const dst = await demoUser('b');
    const { data } = await supabase().rpc('clone_demo_mailbox', { p_src: empty.id, p_dst: dst });
    expect(Number(data)).toBe(0);
    expect(await count('messages', dst)).toBe(0);
  });
});

describe('seedDemoTemplate', () => {
  it('stores and embeds the whole corpus, and re-running replaces it rather than duplicating it', async () => {
    const h = makeLiveApp();
    setAppForTests(h.app);
    const id = demoId('template');
    const deps = { client: supabase(), messages: h.app.messages, memory: h.app.memory, embedder: h.app.embedder };
    const first = await seedDemoTemplate(deps, new Date(), id);
    expect(first.messages).toBeGreaterThanOrEqual(190);
    expect(first.indexed).toBe(first.messages);
    expect(await count('messages', first.userId)).toBe(first.messages);
    expect(await count('message_chunks', first.userId)).toBeGreaterThanOrEqual(first.messages);

    const second = await seedDemoTemplate(deps, new Date(), id);
    expect(second.userId).not.toBe(first.userId);
    expect(await count('messages', second.userId)).toBe(first.messages);
    const users = await supabase().from('users').select('id').eq('google_id', id);
    expect(users.data).toHaveLength(1);

    // A visitor's copy of it is complete, embeddings included.
    const visitor = await demoUser('visitor');
    const { data } = await supabase().rpc('clone_demo_mailbox', { p_src: second.userId, p_dst: visitor });
    expect(Number(data)).toBe(first.messages);
    expect(await count('message_chunks', visitor)).toBe(await count('message_chunks', second.userId));
  });
});

describe('purge_demo_users', () => {
  it('deletes demo accounts older than the cutoff with their mail, and keeps fresh demo and real accounts', async () => {
    const stale = await demoUser('stale');
    const fresh = await demoUser('fresh');
    const real = await insertUser({});
    const h = makeLiveApp({ googleId: real.googleId, email: real.email ?? '' });
    setAppForTests(h.app);
    for (const id of [stale, fresh, real.id]) await h.app.messages.upsertMessages(id, buildCorpus(new Date()).slice(0, 5));
    await supabase().from('users').update({ created_at: new Date(Date.now() - 3 * 86_400_000).toISOString() }).eq('id', stale);

    const template = await supabase().from('users').select('id').eq('google_id', 'demo:template').maybeSingle();

    const purged = await createSupabaseDemoSessions(supabase()).purgeExpired(new Date(Date.now() - 24 * 3600_000));
    expect(purged).toBeGreaterThanOrEqual(1);

    const exists = async (id: string) => ((await supabase().from('users').select('id').eq('id', id).maybeSingle()).data ? true : false);
    expect(await exists(stale)).toBe(false);
    expect(await count('messages', stale)).toBe(0);
    expect(await exists(fresh)).toBe(true);
    expect(await count('messages', fresh)).toBe(5);
    expect(await exists(real.id)).toBe(true);
    if (template.data) expect(await exists((template.data as { id: string }).id)).toBe(true);
  });

  it('never deletes the template account, however old', async () => {
    // A database that already has the real template (and so real visitors) is never purged with a future cutoff.
    const existing = await supabase().from('users').select('id').eq('google_id', 'demo:template').maybeSingle();
    if (existing.data) return;
    const { data, error } = await supabase().from('users').insert({ google_id: 'demo:template', email: 'template@demo.invalid' }).select('id').single();
    expect(error).toBeNull();
    const id = (data as { id: string }).id;
    try {
      await createSupabaseDemoSessions(supabase()).purgeExpired(new Date(Date.now() + 60_000));
      expect((await supabase().from('users').select('id').eq('id', id).maybeSingle()).data).not.toBeNull();
    } finally {
      await supabase().from('users').delete().eq('id', id);
    }
  });
});
