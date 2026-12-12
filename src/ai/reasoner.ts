import Anthropic from '@anthropic-ai/sdk';
import { ConfigError } from '../config';

export interface CompleteRequest {
  system: string;
  prompt: string;
  maxTokens: number;
}

export interface Completion {
  text: string;
  /** Input plus output tokens, counted against the user's daily budget. */
  tokens: number;
}

/** The only door to a language model. Features build prompts and parse the text; tests inject a fake. */
export interface Reasoner {
  complete(request: CompleteRequest): Promise<Completion>;
}

/** The model failed, refused, or was cut off. Reported to clients as AI_UPSTREAM_ERROR. */
export class ReasonerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReasonerError';
  }
}

export const DEFAULT_MODEL = 'claude-haiku-5-5';

export function createAnthropicReasoner(apiKey: string | undefined, model: string = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL): Reasoner {
  let client: Anthropic | undefined;
  return {
    async complete(request) {
      if (!apiKey) throw new ConfigError('ANTHROPIC_API_KEY is not set');
      client ??= new Anthropic({ apiKey, maxRetries: 1, timeout: 45_000 });
      try {
        const response = await client.messages.create({
          model,
          max_tokens: request.maxTokens,
          system: request.system,
          output_config: { effort: 'low' },
          messages: [{ role: 'user', content: request.prompt }],
        });
        if (response.stop_reason === 'refusal') throw new ReasonerError('the model declined this request');
        if (response.stop_reason === 'max_tokens') throw new ReasonerError('the model ran out of room');
        const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
        return { text, tokens: response.usage.input_tokens + response.usage.output_tokens };
      } catch (err) {
        if (err instanceof ReasonerError) throw err;
        if (err instanceof Anthropic.APIError) throw new ReasonerError(`model request failed (${err.status ?? 'network'})`);
        throw err;
      }
    },
  };
}
