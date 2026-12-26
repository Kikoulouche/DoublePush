import path from 'node:path';
import { findProgram, runProgram } from '../../platform/programs';
import { DoublePushError } from '../errors';
import { exists } from './copy';

/**
 * The commands that install what a project needs. They are written here, and never read from the
 * project. They may still run programs of its packages: only the user can start one.
 */
const INSTALLERS = [
  { id: 'npm', files: ['package-lock.json', 'npm-shrinkwrap.json'], command: ['npm', 'ci'] },
  {
    id: 'pnpm',
    files: ['pnpm-lock.yaml'],
    command: ['pnpm', 'install', '--frozen-lockfile'],
  },
  { id: 'yarn', files: ['yarn.lock'], command: ['yarn', 'install'] },
  { id: 'bun', files: ['bun.lock', 'bun.lockb'], command: ['bun', 'install'] },
  { id: 'uv', files: ['uv.lock'], command: ['uv', 'sync'] },
  { id: 'poetry', files: ['poetry.lock'], command: ['poetry', 'install'] },
  { id: 'cargo', files: ['Cargo.lock'], command: ['cargo', 'fetch', '--locked'] },
  { id: 'go', files: ['go.sum'], command: ['go', 'mod', 'download'] },
  { id: 'composer', files: ['composer.lock'], command: ['composer', 'install'] },
  { id: 'bundler', files: ['Gemfile.lock'], command: ['bundle', 'install'] },
] as const;

export type InstallerId = (typeof INSTALLERS)[number]['id'];
export const INSTALLER_IDS = INSTALLERS.map(({ id }) => id);

export interface Installer {
  id: InstallerId;
  /** The file that shows it is used here. */
  file: string;
  command: string;
}

/** What could be installed: the project uses it, and this computer has the program. */
export async function findInstallers(root: string): Promise<Installer[]> {
  const found: Installer[] = [];
  for (const { id, files, command } of INSTALLERS)
    for (const file of files)
      if (await exists(path.join(root, file))) {
        if (await findProgram(command[0])) found.push({ id, file, command: command.join(' ') });
        break;
      }
  return found;
}

/** Runs one of these commands. To be called only after the user agreed to this very command. */
export async function install(
  root: string,
  id: InstallerId,
  signal: AbortSignal | undefined,
): Promise<void> {
  const installer = (await findInstallers(root)).find((item) => item.id === id);
  const [name = '', ...args] = INSTALLERS.find((item) => item.id === id)?.command ?? [];
  const program = installer && (await findProgram(name));
  if (!program) throw new DoublePushError('invalid-input', 'This program is not available.');
  let code: number | null;
  try {
    const all = { ...program, args: [...program.args, ...args] };
    code = await runProgram(all, { cwd: root, signal });
  } catch (error) {
    if (signal?.aborted) throw new DoublePushError('aborted', 'The operation was cancelled.');
    throw error;
  }
  if (code !== 0)
    throw new DoublePushError('command-failed', `${installer.command} ended with ${String(code)}.`);
}
