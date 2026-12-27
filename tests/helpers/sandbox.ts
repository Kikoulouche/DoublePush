import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished } from 'vitest';
import { CompleteRepo } from '../../src/core/git/completeRepo';
import { DEFAULT_EXCLUSIONS } from '../../src/core/git/defaultExclusions';
import { PublicRepo } from '../../src/core/git/publicRepo';
import { Allowances } from '../../src/core/security/allowances';
import { DenyList } from '../../src/core/security/denylist';
import { PublicGuard } from '../../src/core/security/guard';
import type { HookRunner } from '../../src/core/security/hookScript';
import { protect } from '../../src/core/security/protect';
import type { Visibility } from '../../src/core/security/visibility';
import { projectStore, type ProjectStore } from '../../src/core/storage/projectStore';
import { pushComplete, pushPublic } from '../../src/core/sync/push';
import { recordComplete, recordPublic } from '../../src/core/sync/record';
import { FAKE } from './secrets';

/** What Git starts: with Node, or with a packaged application when its path is given. */
function program(flag: string, script: string): HookRunner {
  const packaged = process.env['DOUBLEPUSH_PROGRAM'];
  if (packaged) return { command: path.resolve(packaged), args: [flag] };
  const file = fileURLToPath(new URL(`../../out/${script}`, import.meta.url));
  return { command: process.execPath, args: [file] };
}
export const hookRunner = program('--pre-push-check', 'pre-push.mjs');
export const credentialHelper = program('--credential-relay', 'credential.mjs');

export interface Output {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** Git as any other program would run it, without the safeguards of the application. */
export function rawGit(cwd: string, ...args: string[]): Promise<Output> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, encoding: 'buffer', maxBuffer: 1 << 28 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolve({ code, stdout, stderr: stderr.toString('utf8') });
      },
    );
  });
}

export async function okGit(cwd: string, ...args: string[]): Promise<string> {
  const result = await rawGit(cwd, ...args);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.toString('utf8').trim();
}

/** Every object of a repository, reachable or not. */
export async function allObjects(repository: string): Promise<Buffer> {
  const result = await rawGit(repository, 'cat-file', '--batch-all-objects', '--batch');
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout;
}

export interface Sandbox {
  directory: string;
  project: string;
  publicServer: string;
  privateServer: string;
  store: ProjectStore;
  repo: PublicRepo;
  complete: CompleteRepo;
  deny: DenyList;
  write(file: string, content: string | Buffer): Promise<void>;
  remove(file: string): Promise<void>;
  protect(): Promise<{ hookRepaired: boolean }>;
  guard(): Promise<PublicGuard>;
  commitPublic(message?: string): ReturnType<typeof recordPublic>;
  commitComplete(message?: string, exclusions?: string[]): ReturnType<typeof recordComplete>;
  sendPublic(): ReturnType<typeof pushPublic>;
  sendComplete(visibility?: Visibility): ReturnType<typeof pushComplete>;
  completeGit(...args: string[]): Promise<string>;
}

export async function temporaryDirectory(): Promise<string> {
  // Spaces, accents and brackets everywhere, on purpose.
  const directory = await mkdtemp(path.join(os.tmpdir(), 'double push é [x] '));
  onTestFinished(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  return directory;
}

/** A project with a .env, its two repositories, and two local servers. */
export async function createSandbox(
  options: { gitignore?: string | null; env?: string; autocrlf?: boolean } = {},
): Promise<Sandbox> {
  const directory = await temporaryDirectory();
  const project = path.join(directory, 'my project');
  const publicServer = path.join(directory, 'public.git');
  const privateServer = path.join(directory, 'private.git');
  await mkdir(project);
  await okGit(directory, 'init', '-q', '--bare', publicServer);
  await okGit(directory, 'init', '-q', '--bare', privateServer);
  await okGit(project, 'init', '-q', '-b', 'main');
  await okGit(project, 'remote', 'add', 'origin', publicServer);
  if (options.autocrlf) await okGit(project, 'config', 'core.autocrlf', 'true');

  const write = async (file: string, content: string | Buffer): Promise<void> => {
    const full = path.join(project, file);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  };
  await write('.env', options.env ?? `API_SECRET=${FAKE.envValue}\n`);
  await write('src/app.js', 'console.log("hello");\n');
  if (options.gitignore !== null) await write('.gitignore', options.gitignore ?? '.env\n');

  const store = projectStore(path.join(directory, 'data'), 'project-1');
  const repo = await PublicRepo.open(project);
  const deny = new DenyList();
  const complete = await CompleteRepo.create({
    source: repo,
    gitDir: store.completeGitDir,
    privateUrl: privateServer,
    branch: 'main',
    allowInsecure: true,
  });
  const privateSide = { gitDir: store.completeGitDir, url: privateServer };

  const sandbox: Sandbox = {
    directory,
    project,
    publicServer,
    privateServer,
    store,
    repo,
    complete,
    deny,
    write,
    remove: (file) => rm(path.join(project, file), { recursive: true }),
    protect: () =>
      protect({ repo, store, deny, runner: hookRunner, language: 'en', complete: privateSide }),
    guard: async () =>
      PublicGuard.create({ repo, deny, allowances: await Allowances.load(store.allowances) }),
    commitPublic: async (message = 'Update') =>
      recordPublic({ repo, guard: await sandbox.guard(), message }),
    commitComplete: (message = 'Update', exclusions = [...DEFAULT_EXCLUSIONS]) =>
      recordComplete({ complete, source: repo, exclusions, message }),
    sendPublic: async () =>
      pushPublic({ repo, guard: await sandbox.guard(), remote: 'origin', privateSide }),
    sendComplete: (visibility = 'private') =>
      pushComplete({ complete, visibility: () => Promise.resolve(visibility) }),
    completeGit: (...args) =>
      okGit(project, `--git-dir=${store.completeGitDir}`, `--work-tree=${project}`, ...args),
  };
  await sandbox.protect();
  return sandbox;
}

export const filesOf = async (repository: string, commit = 'main'): Promise<string[]> =>
  (await okGit(repository, 'ls-tree', '-r', '-z', '--name-only', commit))
    .split('\0')
    .filter((name) => name !== '');

export const read = (sandbox: Sandbox, file: string): Promise<Buffer> =>
  readFile(path.join(sandbox.project, file));

export const copyFolder = (from: string, to: string): Promise<void> =>
  cp(from, to, { recursive: true });
