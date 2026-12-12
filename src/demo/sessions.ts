import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabase } from '../db/client';
import type { UsersStore } from '../db/users';
import { DEMO_PREFIX, DEMO_TEMPLATE_ID } from './mailbox';

/** Demo accounts live this long; the daily cron deletes older ones. */
export const DEMO_TTL_MS = 24 * 60 * 60 * 1000;

/** The seeded template mailbox is missing: the seed script has not been run against this database. */
export class DemoUnavailableError extends Error {
  constructor() {
    super('the demo mailbox has not been seeded');
    this.name = 'DemoUnavailableError';
  }
}

/** Creates and removes the throwaway demo accounts. */
export interface DemoSessions {
  /** The template account's id (also the key of the global demo rate limit); null when it was never seeded. */
  templateUserId(): Promise<string | null>;
  /** Makes a new demo account holding a copy of the seeded mailbox, embeddings included; returns its users.id. */
  create(): Promise<string>;
  /** Deletes demo accounts created before `before`, with everything they own; returns how many. */
  purgeExpired(before: Date): Promise<number>;
}

export function createSupabaseDemoSessions(client: SupabaseClient = getSupabase()): DemoSessions {
  const templateUserId = async (): Promise<string | null> => {
    const { data, error } = await client.from('users').select('id').eq('google_id', DEMO_TEMPLATE_ID).maybeSingle();
    if (error) throw new Error(`demo.templateUserId failed: ${error.message}`);
    return (data as { id: string } | null)?.id ?? null;
  };
  return {
    templateUserId,
    async create() {
      const template = await templateUserId();
      if (!template) throw new DemoUnavailableError();
      const key = randomUUID();
      const { data, error } = await client
        .from('users')
        .insert({
          google_id: `${DEMO_PREFIX}${key}`,
          email: `demo-${key.slice(0, 8)}@demo.invalid`,
          ai_enabled: true,
          history_id: '0',
          last_synced_at: new Date().toISOString(),
        })
        .select('id')
        .single();
      if (error || !data) throw new Error(`demo.create failed: ${error?.message ?? 'no row'}`);
      const id = (data as { id: string }).id;
      const { data: copied, error: cloneError } = await client.rpc('clone_demo_mailbox', { p_src: template, p_dst: id });
      if (cloneError || !(Number(copied) > 0)) {
        await client.from('users').delete().eq('id', id);
        throw cloneError ? new Error(`demo.clone failed: ${cloneError.message}`) : new DemoUnavailableError();
      }
      return id;
    },
    async purgeExpired(before) {
      const { data, error } = await client.rpc('purge_demo_users', { p_before: before.toISOString() });
      if (error) throw new Error(`demo.purge failed: ${error.message}`);
      return Number(data);
    },
  };
}

/** The users store as the Gmail cron sees it: demo accounts have no Gmail watch and no history to sync. */
export function withoutDemoAccounts(users: UsersStore): UsersStore {
  const real = (list: Awaited<ReturnType<UsersStore['listUsersNeedingSync']>>) => list.filter((u) => !u.googleId.startsWith(DEMO_PREFIX));
  return {
    upsertUser: (i) => users.upsertUser(i),
    getUserTokens: (g) => users.getUserTokens(g),
    findUserByEmail: (e) => users.findUserByEmail(e),
    findUserById: (i) => users.findUserById(i),
    updateUserTokens: (g, u) => users.updateUserTokens(g, u),
    saveWatch: (g, w) => users.saveWatch(g, w),
    saveWatchExpiry: (g, e) => users.saveWatchExpiry(g, e),
    listUsersNeedingWatchRenewal: async (b) => real(await users.listUsersNeedingWatchRenewal(b)),
    listUsersNeedingSync: async (b) => real(await users.listUsersNeedingSync(b)),
    saveSyncState: (g, s) => users.saveSyncState(g, s),
    setReauthRequired: (g, r) => users.setReauthRequired(g, r),
    setAiEnabled: (i, e) => users.setAiEnabled(i, e),
  };
}
