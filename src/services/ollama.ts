import { z } from 'zod';
import type { Prompt } from '../core/ai/prompt';
import { cleanAnswer } from '../core/ai/prompt';
import { DoublePushError } from '../core/errors';
import { JsonClient, type HttpResponse } from './http';

const tagsSchema = z.object({ models: z.array(z.object({ name: z.string().min(1) })) });
const chatSchema = z.object({ message: z.object({ content: z.string() }) });

/** The models of Ollama (docs/api.md). It answers with text, and nothing else is asked of it. */
export class Ollama {
  private readonly client: JsonClient;

  /** The user accepted this address, encrypted or not, if it is another machine. */
  constructor(url: string) {
    this.client = new JsonClient({ url, allowInsecure: true });
  }

  private async ask(work: Promise<HttpResponse>): Promise<HttpResponse> {
    try {
      return await work;
    } catch (error) {
      if (error instanceof DoublePushError && error.code === 'server-unreachable')
        throw new DoublePushError('ai-unreachable', error.message);
      throw error;
    }
  }

  async models(): Promise<string[]> {
    const response = await this.ask(
      this.client.request('GET', '/api/tags', undefined, { seconds: 5 }),
    );
    const answer = tagsSchema.safeParse(response.body);
    if (response.status !== 200 || !answer.success)
      throw new DoublePushError('ai-unreachable', 'This is not Ollama.');
    return answer.data.models.map(({ name }) => name).sort();
  }

  async write(
    prompt: Prompt,
    options: { model: string; seconds: number; signal?: AbortSignal | undefined },
  ): Promise<string> {
    const { model, seconds, signal } = options;
    const length = prompt.system.length + prompt.user.length;
    const response = await this.ask(
      this.client.request(
        'POST',
        '/api/chat',
        {
          model,
          stream: false,
          think: false,
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: prompt.user },
          ],
          // Without it, Ollama silently drops the beginning of a long text.
          options: { temperature: 0.2, num_predict: 1000, num_ctx: contextFor(length) },
        },
        { signal, seconds },
      ),
    );
    if (response.status === 404)
      throw new DoublePushError('ai-model-missing', `The model is not installed: ${model}`);
    const answer = chatSchema.safeParse(response.body);
    if (response.status !== 200 || !answer.success)
      throw new DoublePushError('ai-failed', `Ollama answered ${response.status}.`);
    const text = cleanAnswer(answer.data.message.content);
    if (text === '') throw new DoublePushError('ai-failed', 'The model answered nothing.');
    return text;
  }
}

/** Three characters for a token, at worst, and room for the answer. */
const contextFor = (characters: number): number =>
  [4096, 8192, 16384].find((size) => size >= characters / 3 + 1000) ?? 16384;
