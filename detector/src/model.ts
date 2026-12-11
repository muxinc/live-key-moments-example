import Anthropic from '@anthropic-ai/sdk';
import { ANSWER_SCHEMA, AnswerError, parseAnswer, type Answer } from './schema.ts';
import { SYSTEM_PROMPT, type UserContent } from './prompt.ts';

export const MODEL = 'claude-opus-5-5';

export type Usage = { inputTokens: number; outputTokens: number };
export type Asker = (content: UserContent, window: { first: number; last: number }) => Promise<{ answer: Answer; usage: Usage }>;

export function createAsker(client: Anthropic = new Anthropic()): Asker {
  return async (content, window) => {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: ANSWER_SCHEMA as unknown as Record<string, unknown> } },
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: content as Anthropic.Beta.BetaContentBlockParam[] }],
    });
    if (response.stop_reason === 'max_tokens') throw new AnswerError(`the answer was cut off at max_tokens (${response.usage.output_tokens} output tokens)`);
    if (response.stop_reason === 'refusal') throw new AnswerError(`the model refused (${response.stop_details?.category ?? 'no category'})`);
    const text = response.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')?.text;
    if (!text) throw new AnswerError(`no text in the answer (stop_reason ${response.stop_reason})`);
    return { answer: parseAnswer(JSON.parse(text), window), usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens } };
  };
}
