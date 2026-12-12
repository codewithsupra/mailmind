import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabase } from '../db/client';

export interface LimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/** Fixed-window rate limiting and a daily AI token budget, both stored in Postgres (no extra service). */
export interface Limits {
  hit(userId: string, bucket: string, limit: number, windowSeconds: number): Promise<LimitResult>;
  tokensUsedToday(userId: string): Promise<number>;
  addTokens(userId: string, tokens: number): Promise<number>;
}

export function createSupabaseLimits(client: SupabaseClient = getSupabase()): Limits {
  return {
    async hit(userId, bucket, limit, windowSeconds) {
      const { data, error } = await client.rpc('hit_rate_limit', { p_user: userId, p_bucket: bucket, p_window_seconds: windowSeconds, p_limit: limit });
      const row = (Array.isArray(data) ? data[0] : data) as { allowed: boolean; remaining: number; retry_after: number } | undefined;
      if (error || !row) throw new Error(`limits.hit failed: ${error?.message ?? 'no result'}`);
      return { allowed: row.allowed, remaining: row.remaining, retryAfterSeconds: row.retry_after };
    },
    async tokensUsedToday(userId) {
      const { data, error } = await client.from('ai_usage').select('tokens').eq('user_id', userId).eq('day', new Date().toISOString().slice(0, 10)).maybeSingle();
      if (error) throw new Error(`limits.tokensUsedToday failed: ${error.message}`);
      return (data as { tokens: number } | null)?.tokens ?? 0;
    },
    async addTokens(userId, tokens) {
      const { data, error } = await client.rpc('add_ai_tokens', { p_user: userId, p_tokens: Math.max(0, Math.round(tokens)) });
      if (error) throw new Error(`limits.addTokens failed: ${error.message}`);
      return Number(data);
    },
  };
}
