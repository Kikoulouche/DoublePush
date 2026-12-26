import { randomBytes } from 'node:crypto';
import { messagePrompt, notesPrompt, type Prompt } from '../../../core/ai/prompt';
import { publicDiff } from '../../../core/ai/publicDiff';
import { DoublePushError } from '../../../core/errors';
import { Ollama } from '../../../services/ollama';
import { isThisMachine } from '../../shared/address';
import type { AiSettings } from '../../shared/schema';
import type { Handlers, Host } from './host';

/** Texts proposed by a local AI. What it answers fills a field, and does nothing else. */
export function aiHandlers(host: Host): Pick<Handlers, 'ai.models' | 'ai.message' | 'ai.notes'> {
  const ready = async (): Promise<AiSettings> => {
    const { ai } = await host.settings.read();
    if (!ai.enabled) throw new DoublePushError('invalid-input', 'The AI is turned off.');
    // The code would leave this machine: only for the very address the user agreed to.
    if (!isThisMachine(ai.url) && ai.accepted !== ai.url)
      throw new DoublePushError('ai-remote', 'The user did not agree to this address.');
    return ai;
  };

  const write = async (
    ai: AiSettings,
    prompt: (preferences: Parameters<typeof messagePrompt>[1], mark: string) => Prompt,
    signal: AbortSignal,
  ): Promise<string> => {
    if (ai.model === '') throw new DoublePushError('ai-model-missing', 'No model was chosen.');
    const { style, instructions } = ai;
    const language = ai.language === 'interface' ? await host.language() : ai.language;
    const mark = `data-${randomBytes(6).toString('hex')}`;
    return new Ollama(ai.url).write(prompt({ language, style, instructions }, mark), {
      model: ai.model,
      seconds: ai.timeout,
      signal,
    });
  };

  return {
    'ai.models': async () => new Ollama((await ready()).url).models(),
    'ai.message': ({ id }) =>
      host.lasting(id, async (signal) => {
        const ai = await ready();
        const diff = await publicDiff(await host.open(id), signal);
        return write(ai, (wanted, mark) => messagePrompt(diff, wanted, mark), signal);
      }),
    'ai.notes': ({ id, notes }) =>
      host.lasting(id, async (signal) => {
        const ai = await ready();
        const project = await host.open(id);
        if (project.record.publicRemote === null || notes.trim() === '')
          throw new DoublePushError('ai-nothing', 'There is nothing to write about.');
        const { blocking } = (await project.guard(signal)).checkReleaseNotes(notes);
        if (blocking.length > 0)
          throw new DoublePushError('blocked', 'A check objects: nothing was given to the AI.');
        return write(ai, (wanted, mark) => notesPrompt(notes, wanted, mark), signal);
      }),
  };
}
