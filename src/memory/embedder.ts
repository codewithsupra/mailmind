export const EMBEDDING_DIMENSIONS = 384;

/** Turns texts into unit-length vectors; inner product of two of them is their cosine similarity. */
export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}

/** Calls the `embed` Supabase Edge Function (gte-small, runs inside Supabase, no external key). */
export function createEdgeEmbedder(supabaseUrl: string, serviceKey: string, fetchFn: typeof fetch = fetch): Embedder {
  const endpoint = `${supabaseUrl.replace(/\/$/, '')}/functions/v1/embed`;
  const BATCH = 16;
  return {
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({ texts: texts.slice(i, i + BATCH) }),
        });
        if (!res.ok) throw new Error(`embed function failed: HTTP ${res.status}`);
        const body = (await res.json()) as { embeddings?: unknown };
        const rows = body.embeddings;
        if (!Array.isArray(rows) || rows.length !== Math.min(BATCH, texts.length - i) || rows.some((r) => !Array.isArray(r) || r.length !== EMBEDDING_DIMENSIONS)) {
          throw new Error('embed function returned unexpected data');
        }
        out.push(...(rows as number[][]));
      }
      return out;
    },
  };
}
