import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { redactUrls } from '../redact';

export interface GitOptions {
  cwd: string;
  /** Written to standard input. */
  input?: string | Buffer;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
  /** Exit codes that are answers rather than failures. 0 is always accepted. */
  okCodes?: readonly number[];
  /** Added to the environment of Git and of the programs it starts. Never a secret. */
  env?: Readonly<Record<string, string>> | undefined;
}

export interface GitResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

export class GitError extends DoublePushError {
  readonly exitCode: number | null;
  readonly stderr: string;

  constructor(args: readonly string[], exitCode: number | null, stderr: string) {
    const safe = redactUrls(stderr).trim();
    super('git-failed', `git ${redactUrls(args.join(' '))} failed (${String(exitCode)}): ${safe}`);
    this.name = 'GitError';
    this.exitCode = exitCode;
    this.stderr = safe;
  }
}

/**
 * Git variables inherited from the parent process could point a command at another repository
 * (a hook receives GIT_DIR, for instance) or write secrets to a trace. Only these survive.
 */
const KEPT_GIT_VARIABLES = new Set([
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_EXEC_PATH',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_SSL_CAINFO',
  'GIT_SSL_CAPATH',
]);

export function gitEnvironment(cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    const upper = name.toUpperCase();
    if (!upper.startsWith('GIT_') || KEPT_GIT_VARIABLES.has(upper)) env[name] = value;
  }
  env['LC_ALL'] = 'C';
  env['GIT_TERMINAL_PROMPT'] = '0';
  // Empty rather than absent: otherwise Git falls back on SSH_ASKPASS and opens a window.
  env['GIT_ASKPASS'] = '';
  // What is pushed is the real history, not the one shown by "git replace".
  env['GIT_NO_REPLACE_OBJECTS'] = '1';
  // A project without .git must not fall back on a repository in a parent folder.
  env['GIT_CEILING_DIRECTORIES'] = path.dirname(cwd);
  return env;
}

/** The first argument that is the subcommand, after the global options. */
function subcommandIndex(args: readonly string[]): number {
  let index = 0;
  while (index < args.length) {
    const arg = args[index] ?? '';
    if (arg === '-c' || arg === '-C') index += 2;
    else if (arg.startsWith('-')) index += 1;
    else return index;
  }
  return index;
}

/** A last line of defence against commands that destroy work or bypass a protection. */
export function assertAllowed(args: readonly string[]): void {
  const at = subcommandIndex(args);
  const command = args[at];
  const rest = args.slice(at + 1);
  const end = rest.indexOf('--');
  const options = (end === -1 ? rest : rest.slice(0, end)).filter((arg) => arg.startsWith('-'));
  const refuse = (reason: string): never => {
    throw new DoublePushError('git-forbidden', `Refused: git ${command ?? ''} (${reason})`);
  };

  if (command === undefined) return;
  if (command === 'clean') refuse('deletes files');
  if (command === 'reset' && options.some((o) => /^--(hard|merge|keep)$/.test(o)))
    refuse('overwrites files');
  if (command === 'rm' && !options.includes('--cached')) refuse('deletes files');
  if (command === 'push') {
    if (options.some((o) => /^(--force|--mirror|--delete|--prune|--no-verify|-[a-z]*[fd])/.test(o)))
      refuse('rewrites or removes published history, or skips the hook');
    if (rest.some((arg) => arg.startsWith('+') || arg.startsWith(':'))) refuse('forced refspec');
  }
}

/**
 * The commands started within an operation, to be shown in advanced mode. No secret can be there:
 * tokens are never arguments, and passwords in addresses are masked.
 */
export const commandLog = new AsyncLocalStorage<string[]>();

const quoted = (arg: string): string => (/^[\w@%+=:,./{}^-]+$/.test(arg) ? arg : `'${arg}'`);

function start(args: readonly string[], options: GitOptions): ChildProcessWithoutNullStreams {
  assertAllowed(args);
  commandLog.getStore()?.push(redactUrls(['git', ...args.map(quoted)].join(' ')));
  return spawn('git', args, {
    cwd: options.cwd,
    env: { ...gitEnvironment(options.cwd), ...options.env },
    windowsHide: true,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.timeoutMs ? { timeout: options.timeoutMs } : {}),
  });
}

/** Runs git and hands each chunk of output to `onChunk`. Never goes through a shell. */
export function streamGit(
  args: readonly string[],
  options: GitOptions,
  onChunk: (chunk: Buffer) => void,
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = start(args, options);
    const stderr: Buffer[] = [];
    let failure: Error | undefined;

    child.stdout.on('data', (chunk: Buffer) => {
      if (failure) return;
      try {
        onChunk(chunk);
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
        child.kill();
      }
    });
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    // Git may stop reading early; its exit code tells what happened.
    child.stdin.on('error', () => undefined);
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.name === 'AbortError')
        reject(new DoublePushError('aborted', 'The operation was cancelled.'));
      else if (error.code === 'ENOENT')
        reject(new DoublePushError('git-missing', 'Git, or the folder, was not found.'));
      else reject(error);
    });
    child.on('close', (code) => {
      const text = Buffer.concat(stderr).toString('utf8');
      if (failure) reject(failure);
      else if (code === 0 || (code !== null && options.okCodes?.includes(code)))
        resolve({ code, stderr: text });
      else reject(new GitError(args, code, text));
    });
    child.stdin.end(options.input ?? '');
  });
}

export async function runGit(args: readonly string[], options: GitOptions): Promise<GitResult> {
  const chunks: Buffer[] = [];
  const { code, stderr } = await streamGit(args, options, (chunk) => chunks.push(chunk));
  return { code, stderr, stdout: Buffer.concat(chunks) };
}

/** Splits the output of a "-z" command. */
export function splitNul(output: Buffer): string[] {
  const parts = output.toString('utf8').split('\0');
  if (parts.at(-1) === '') parts.pop();
  return parts;
}

export const joinNul = (paths: Iterable<string>): string =>
  Array.from(paths, (item) => `${item}\0`).join('');

export const MINIMUM_GIT: readonly [number, number] = [2, 40];

export async function assertGitVersion(cwd: string): Promise<string> {
  const text = (await runGit(['--version'], { cwd })).stdout.toString('utf8');
  const match = /(\d+)\.(\d+)[\w.]*/.exec(text);
  const major = Number(match?.[1] ?? 0);
  const minor = Number(match?.[2] ?? 0);
  if (major < MINIMUM_GIT[0] || (major === MINIMUM_GIT[0] && minor < MINIMUM_GIT[1]))
    throw new DoublePushError('git-too-old', `Git ${MINIMUM_GIT.join('.')} or newer is required.`);
  return match?.[0] ?? '';
}
