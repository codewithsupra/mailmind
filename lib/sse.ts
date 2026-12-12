export interface SseEvent {
  event: string;
  data: unknown;
}

/** Splits a growing text buffer into complete server-sent events; returns them and the unfinished remainder. */
export function drainSse(buffer: string): { events: SseEvent[]; rest: string } {
  const blocks = buffer.split('\n\n');
  const rest = blocks.pop() ?? '';
  const events: SseEvent[] = [];
  for (const block of blocks) {
    const event = /^event: (.+)$/m.exec(block)?.[1];
    const data = /^data: (.+)$/m.exec(block)?.[1];
    if (!event || data === undefined) continue;
    try {
      events.push({ event, data: JSON.parse(data) });
    } catch {
      // a malformed event is skipped, not fatal
    }
  }
  return { events, rest };
}
