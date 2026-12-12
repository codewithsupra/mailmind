// Supabase Edge Function: turns texts into 384-d gte-small embeddings. Runs inside Supabase, so no embedding API key.
// Called only by the MailMind server with the service-role key (verify_jwt stays on).
// Deploy: supabase functions deploy embed --project-ref <ref>
declare const Supabase: { ai: { Session: new (model: string) => { run(input: string, opts: { mean_pool: boolean; normalize: boolean }): Promise<number[]> } } };

const session = new Supabase.ai.Session('gte-small');

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  const body = (await req.json().catch(() => null)) as { texts?: unknown } | null;
  const texts = body?.texts;
  if (!Array.isArray(texts) || texts.length === 0 || texts.length > 16 || texts.some((t) => typeof t !== 'string')) {
    return new Response(JSON.stringify({ error: 'texts must be 1 to 16 strings' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }
  const embeddings: number[][] = [];
  for (const text of texts as string[]) {
    embeddings.push(Array.from(await session.run(text.slice(0, 4000), { mean_pool: true, normalize: true })));
  }
  return new Response(JSON.stringify({ embeddings }), { headers: { 'Content-Type': 'application/json' } });
});
