import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DenyList } from '../../src/core/security/denylist';
import { openProject, type Project } from '../../src/core/projects/project';
import {
  downloadProject,
  placeProject,
  type Recovery,
  type RecoveryChoices,
} from '../../src/core/projects/recover';
import { addProject, type SetupContext } from '../../src/core/projects/setup';
import { sendAll, type SendResult } from '../../src/core/sync/send';
import {
  receiveAll,
  type ReceiveOptions,
  type ReceiveResult,
  type Resolution,
} from '../../src/core/sync/receive';
import type { FileConflict } from '../../src/core/git/merge';
import { createFolder, type Folder } from './folder';
import { plainServers } from './plainServers';
import { hookRunner, okGit } from './sandbox';

/** One computer: its own data folder, and its own copy of the project. */
export interface Machine {
  root: string;
  context: SetupContext;
  project: Project;
  write(file: string, content: string | Buffer): Promise<void>;
  read(file: string): Promise<string>;
  remove(file: string): Promise<void>;
  git(...args: string[]): Promise<string>;
  /** Status of .git, then of the complete repository. */
  status(): Promise<[string, string]>;
  send(message?: string): Promise<SendResult>;
  receive(
    options?: Partial<ReceiveOptions>,
  ): Promise<{ result: ReceiveResult; pending: FileConflict[] }>;
  /** Restarts DoublePush. */
  reopen(): Promise<void>;
}

export async function machineOf(context: SetupContext, id: string): Promise<Machine> {
  const project = await openProject(id, context);
  const { root } = project.record;
  const at = (file: string): string => path.join(root, file);
  const machine: Machine = {
    root,
    context,
    project,
    write: async (file, content) => {
      await mkdir(path.dirname(at(file)), { recursive: true });
      await writeFile(at(file), content);
    },
    read: (file) => readFile(at(file), 'utf8'),
    remove: (file) => rm(at(file), { recursive: true }),
    git: (...args) => okGit(root, ...args),
    status: async () => [
      await okGit(root, 'status', '--porcelain'),
      (
        await machine.project.complete.git(['status', '--porcelain', '--untracked-files=no'])
      ).stdout.toString('utf8'),
    ],
    send: (message = 'Update') => sendAll(machine.project, plainServers, { message }),
    receive: (options = {}) =>
      receiveAll(machine.project, plainServers, {
        messages: { local: 'Local work', merge: 'Join both machines' },
        ...options,
      }),
    reopen: async () => {
      machine.project = await openProject(id, context);
    },
  };
  return machine;
}

export interface Pair {
  folder: Folder;
  /** Where the project was added. */
  first: Machine;
  /** Where it was recovered. */
  second: Machine;
}

export async function recoverOn(
  folder: Folder,
  name: string,
  options: {
    choices?: Partial<RecoveryChoices>;
    platform?: NodeJS.Platform;
    dataDirectory?: string;
  } = {},
): Promise<{ machine: Machine; recovery: Recovery }> {
  const { choices = {}, platform } = options;
  const parent = path.join(folder.directory, name);
  await mkdir(parent, { recursive: true });
  const context: SetupContext = {
    dataDirectory: path.join(folder.directory, `data ${name}`),
    deny: new DenyList(),
    runner: hookRunner,
  };
  const recovery = await downloadProject(
    { privateUrl: folder.privateServer, allowInsecure: true, ...(platform ? { platform } : {}) },
    context,
  );
  const { record } = await placeProject(
    recovery.id,
    {
      name: 'Shop',
      parent,
      folder: 'shop',
      publicUrl: folder.publicServer,
      language: 'en',
      ...choices,
    },
    context,
    platform,
  );
  return { machine: await machineOf(context, record.id), recovery };
}

export async function createMachine(prepare?: (folder: Folder) => Promise<void>): Promise<{
  folder: Folder;
  first: Machine;
}> {
  const folder = await createFolder();
  await prepare?.(folder);
  const { record } = await addProject(
    await folder.analyze(null),
    { ...folder.choices, publicUrl: folder.publicServer, gitignore: '.env\n' },
    folder.context,
  );
  return { folder, first: await machineOf(folder.context, record.id) };
}

/** A project sent from one machine, then recovered on another one. */
export async function createPair(prepare?: (folder: Folder) => Promise<void>): Promise<Pair> {
  const { folder, first } = await createMachine(prepare);
  await first.send('First');
  const { machine } = await recoverOn(folder, 'second');
  return { folder, first, second: machine };
}

/** Takes every conflict the same way. */
export const resolveAll = (
  pending: readonly FileConflict[],
  resolution: Resolution,
): Map<string, Resolution> => new Map(pending.map(({ id }) => [id, resolution]));
