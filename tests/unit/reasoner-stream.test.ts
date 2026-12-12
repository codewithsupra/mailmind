import Anthropic from '@anthropic-ai/sdk';
import { createAnthropicReasoner, ReasonerError, type StreamPart } from '../../src/ai/reasoner';

const streamMock = jest.fn();

jest.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error {
    constructor(readonly status: number) {
      super('api error');
    }
  }
  class Anthropic {
    static APIError = APIError;
    messages = { stream: (params: unknown) => streamMock(params) };
  }
  return { __esModule: true, default: Anthropic };
});

function fakeStream(deltas: string[], stop: string, error?: Error) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const text of deltas) yield { type: 'content_block_delta', delta: { type: 'text_delta', text } };
      yield { type: 'message_delta' };
      if (error) throw error;
    },
    finalMessage: async () => ({ stop_reason: stop, usage: { input_tokens: 30, output_tokens: 12 } }),
  };
}

async function collect(gen: AsyncGenerator<StreamPart>): Promise<StreamPart[]> {
  const out: StreamPart[] = [];
  for await (const part of gen) out.push(part);
  return out;
}

const request = { system: 's', messages: [{ role: 'user' as const, content: 'hi' }], maxTokens: 50 };

describe('anthropic reasoner stream', () => {
  beforeEach(() => streamMock.mockReset());

  it('yields text deltas, then the total tokens', async () => {
    streamMock.mockReturnValue(fakeStream(['Hel', 'lo'], 'end_turn'));
    const parts = await collect(createAnthropicReasoner('key', 'm').stream(request));
    expect(parts).toEqual([{ type: 'text', text: 'Hel' }, { type: 'text', text: 'lo' }, { type: 'done', tokens: 42, truncated: false }]);
    expect(streamMock).toHaveBeenCalledWith(expect.objectContaining({ model: 'm', max_tokens: 50, system: 's', messages: request.messages }));
  });

  it('flags an answer cut off by the token limit', async () => {
    streamMock.mockReturnValue(fakeStream(['Long'], 'max_tokens'));
    const parts = await collect(createAnthropicReasoner('key').stream(request));
    expect(parts[parts.length - 1]).toEqual({ type: 'done', tokens: 42, truncated: true });
  });

  it('turns a refusal and API failures into ReasonerError', async () => {
    streamMock.mockReturnValue(fakeStream([], 'refusal'));
    await expect(collect(createAnthropicReasoner('key').stream(request))).rejects.toBeInstanceOf(ReasonerError);
    const ApiError = Anthropic.APIError as unknown as new (status: number) => Error;
    streamMock.mockReturnValue(fakeStream(['a'], 'end_turn', new ApiError(529)));
    await expect(collect(createAnthropicReasoner('key').stream(request))).rejects.toThrow('model request failed (529)');
  });

  it('needs a key', async () => {
    await expect(collect(createAnthropicReasoner(undefined).stream(request))).rejects.toMatchObject({ name: 'ConfigError' });
  });
});
