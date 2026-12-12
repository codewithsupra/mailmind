import type { SupabaseClient } from '@supabase/supabase-js';
import type { MessageRow, MessagesStore, MessageReader } from '../db/messages';
import { toMessageRow } from '../db/messages';
import { indexMessages, MAX_INDEX_BATCH, type MemoryDeps } from '../memory/ingest';
import { buildCorpus, DEMO_PERSONA } from './corpus';
import { DEMO_TEMPLATE_ID } from './mailbox';

export interface SeedDeps extends MemoryDeps {
  client: SupabaseClient;
  messages: MessagesStore & MessageReader;
  log?: (line: string) => void;
}

/**
 * Rebuilds the template demo mailbox from the built-in corpus: replaces any previous template, stores the messages and
 * embeds every one. Run once per database (and again after changing the corpus): `npm run seed:demo`.
 */
export async function seedDemoTemplate(deps: SeedDeps, base: Date = new Date(), templateId: string = DEMO_TEMPLATE_ID): Promise<{ messages: number; indexed: number; userId: string }> {
  const log = deps.log ?? (() => undefined);
  await deps.client.from('users').delete().eq('google_id', templateId);
  const { data, error } = await deps.client
    .from('users')
    .insert({ google_id: templateId, email: DEMO_PERSONA.email, ai_enabled: true, history_id: '0', last_synced_at: base.toISOString() })
    .select('id')
    .single();
  if (error || !data) throw new Error(`seed: could not create the template account: ${error?.message ?? 'no row'}`);
  const userId = (data as { id: string }).id;

  const corpus = buildCorpus(base);
  const stored = await deps.messages.upsertMessages(userId, corpus);
  log(`stored ${stored} messages`);

  const rows: MessageRow[] = corpus.map((m) => ({ ...toMessageRow(userId, m, base), draft_id: null }));
  let indexed = 0;
  for (let i = 0; i < rows.length; i += MAX_INDEX_BATCH) {
    indexed += await indexMessages(deps, userId, rows.slice(i, i + MAX_INDEX_BATCH));
    log(`indexed ${Math.min(i + MAX_INDEX_BATCH, rows.length)} of ${rows.length}`);
  }
  return { messages: stored, indexed, userId };
}
