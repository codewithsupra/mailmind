export const EMBEDDING_DIMENSIONS = 384;

/** Turns texts into unit-length vectors; inner product of two of them is their cosine similarity. */
export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}

/** Calls the `embed` Supabase Edge Function (gte-small, runs inside Supabase, no external key). */
export function createEdgeEmbedder(supabaseUrl: string, serviceKey: string, fetchFn: typeof fetch = fetch, sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Embedder {
  const endpoint = `${supabaseUrl.replace(/\/$/, '')}/functions/v1/embed`;
  const BATCH = 8;
  const ATTEMPTS = 4;
  return {
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        let res: Response | undefined;
        for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
          res = await fetchFn(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
            body: JSON.stringify({ texts: texts.slice(i, i + BATCH) }),
          });
          // 5xx (including Supabase's 546 "worker resource limit") is usually a cold or busy worker: back off and retry.
          if (res.ok || res.status < 500 || attempt === ATTEMPTS) break;
          await sleep(500 * attempt);
        }
        if (!res || !res.ok) throw new Error(`embed function failed: HTTP ${res?.status}`);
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
