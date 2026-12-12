export interface Chunk {
  index: number;
  content: string;
}

export const CHUNK_CHARS = 1200;
export const CHUNK_OVERLAP = 150;
export const MAX_CHUNKS = 6;

interface Indexable {
  subject: string | null;
  from_name: string | null;
  from_address: string | null;
  body_plain: string | null;
  snippet: string;
}

/** Plain text of a message for embedding: header lines first, so the subject and sender are searchable. */
export function messageText(m: Indexable): string {
  const from = [m.from_name, m.from_address && `<${m.from_address}>`].filter(Boolean).join(' ');
  const head = [m.subject && `Subject: ${m.subject}`, from && `From: ${from}`].filter(Boolean).join('\n');
  const body = (m.body_plain && m.body_plain.trim() !== '' ? m.body_plain : m.snippet).replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return [head, body].filter((s) => s !== '').join('\n\n');
}

/** Splits text into overlapping windows that prefer to break at a paragraph, line or sentence end. At most MAX_CHUNKS. */
export function chunkText(text: string): Chunk[] {
  const clean = text.trim();
  if (clean === '') return [];
  const chunks: Chunk[] = [];
  let start = 0;
  while (start < clean.length && chunks.length < MAX_CHUNKS) {
    let end = Math.min(start + CHUNK_CHARS, clean.length);
    if (end < clean.length) {
      const window = clean.slice(start, end);
      const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf('. '));
      if (cut > CHUNK_CHARS / 2) end = start + cut + 1;
    }
    const content = clean.slice(start, end).trim();
    if (content !== '') chunks.push({ index: chunks.length, content });
    if (end >= clean.length) break;
    start = Math.max(end - CHUNK_OVERLAP, start + 1);
  }
  return chunks;
}
