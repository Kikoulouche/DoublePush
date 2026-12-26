import path from 'node:path';
import { findProgram, runProgram, type Program } from '../../platform/programs';
import { DoublePushError } from '../errors';
import { isInside } from '../storage/files';

/**
 * Commands the user typed, on this machine, to run around a send. There is no shell: a line is a
 * program and its arguments, and quotes only serve to keep spaces.
 */
export function parseCommand(line: string): string[] {
  const words: string[] = [];
  let word = '';
  let started = false;
  let quote = '';
  for (const char of line.trim()) {
    if (quote !== '') {
      if (char === quote) quote = '';
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = '';
      started = false;
    } else {
      // What a shell would act upon would be passed as plain text: better to say it at once.
      if (/[|&;<>`]/.test(char))
        throw new DoublePushError('invalid-input', `"${char}" only has a meaning in a shell.`);
      word += char;
      started = true;
    }
  }
  if (quote !== '') throw new DoublePushError('invalid-input', 'A quote is not closed.');
  if (started) words.push(word);
  if (words[0] === undefined || words[0] === '')
    throw new DoublePushError('invalid-input', 'Empty command.');
  return words;
}

/** "npm" is looked for in PATH. "./build.sh" is a file of the project. */
async function programOf(name: string, root: string): Promise<Program | undefined> {
  if (!/[\\/]/.test(name)) return findProgram(name);
  const file = path.resolve(root, name);
  if (!path.isAbsolute(name) && !isInside(root, file)) return undefined;
  return { file, args: [] };
}

/** Runs the commands one after the other. The first one that fails stops the list. */
export async function runCommands(
  root: string,
  commands: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  for (const line of commands) {
    const [name = '', ...args] = parseCommand(line);
    const program = await programOf(name, root);
    if (!program)
      throw new DoublePushError('command-failed', `The program "${name}" was not found.`);
    let code: number | null;
    try {
      code = await runProgram(
        { ...program, args: [...program.args, ...args] },
        { cwd: root, signal },
      );
    } catch (error) {
      if (signal?.aborted) throw new DoublePushError('aborted', 'The operation was cancelled.');
      throw new DoublePushError('command-failed', `The program "${name}" did not start.`, {
        cause: error,
      });
    }
    // Its arguments may hold a secret: only its name is told.
    if (code !== 0)
      throw new DoublePushError('command-failed', `"${name}" ended with ${String(code)}.`);
  }
}
