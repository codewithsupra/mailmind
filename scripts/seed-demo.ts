import { getSupabase } from '../src/db/client';
import { createSupabaseMessagesStore } from '../src/db/messages';
import { seedDemoTemplate } from '../src/demo/seed';
import { createEdgeEmbedder } from '../src/memory/embedder';
import { createSupabaseMemoryStore } from '../src/memory/store';

try {
  process.loadEnvFile('.env');
} catch {
  // no .env: rely on the process environment
}

async function main(): Promise<void> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (in .env or the environment).');
  const result = await seedDemoTemplate({
    client: getSupabase(),
    messages: createSupabaseMessagesStore(),
    memory: createSupabaseMemoryStore(),
    embedder: createEdgeEmbedder(url, key),
    log: (line) => console.log(line),
  });
  console.log(`Demo template ready: ${result.messages} messages, ${result.indexed} embedded.`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
