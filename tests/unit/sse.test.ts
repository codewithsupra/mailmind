import { drainSse } from '../../lib/sse';

describe('drainSse', () => {
  it('returns complete events and keeps the unfinished tail', () => {
    const a = drainSse('event: token\ndata: {"text":"Hi"}\n\nevent: tok');
    expect(a.events).toEqual([{ event: 'token', data: { text: 'Hi' } }]);
    const b = drainSse(a.rest + 'en\ndata: {"text":"!"}\n\n');
    expect(b.events).toEqual([{ event: 'token', data: { text: '!' } }]);
    expect(b.rest).toBe('');
  });

  it('skips malformed events instead of failing', () => {
    const r = drainSse('event: token\ndata: {oops\n\nevent: done\ndata: {"citations":[1]}\n\n');
    expect(r.events).toEqual([{ event: 'done', data: { citations: [1] } }]);
  });
});
