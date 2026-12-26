import { spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

/** What to start, without any shell. */
export interface Program {
  file: string;
  args: readonly string[];
}

export const isUsable = (file: string): Promise<boolean> =>
  access(file, constants.X_OK).then(
    () => true,
    () => false,
  );

/**
 * Looks for a program in the folders of PATH. Relative ones are left out: a project could bring
 * its own "npm". On Windows, what only exists as a .cmd file would need a shell, so it is not
 * offered, except npm, which node can start by itself.
 */
export async function findProgram(
  name: string,
  platform: NodeJS.Platform = process.platform,
  search = process.env['PATH'] ?? '',
): Promise<Program | undefined> {
  for (const folder of search.split(path.delimiter)) {
    if (!path.isAbsolute(folder)) continue;
    const file = path.join(folder, platform === 'win32' ? `${name}.exe` : name);
    if (await isUsable(file)) return { file, args: [] };
    if (platform !== 'win32' || name !== 'npm') continue;
    const node = path.join(folder, 'node.exe');
    const script = path.join(folder, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if ((await isUsable(node)) && (await isUsable(script))) return { file: node, args: [script] };
  }
  return undefined;
}

/** Runs a program to its end, and returns its exit code. What it prints is not kept. */
export function runProgram(
  { file, args }: Program,
  options: { cwd: string; signal?: AbortSignal | undefined },
): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      stdio: 'ignore',
      windowsHide: true,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    child.on('error', reject);
    child.on('close', resolve);
  });
}

export interface ToolOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Written to its standard input. A stream may follow, such as a file to restore. */
  input?: string;
  then?: Readable;
  /** The program waits for each chunk to be dealt with. */
  onOutput?: (chunk: Buffer) => Promise<void> | void;
  signal?: AbortSignal | undefined;
}

const KEPT_ERRORS = 8 * 1024;

/** Runs a program that has something to say. Its arguments can be read by anyone: no secret. */
export function runTool(
  { file, args }: Program,
  options: ToolOptions,
): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    let stderr = '';
    let failure: Error | undefined;
    const stop = (error: unknown): void => {
      failure ??= error instanceof Error ? error : new Error(String(error));
      child.kill();
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (failure || !options.onOutput) return;
      child.stdout.pause();
      Promise.resolve(chunk)
        .then(options.onOutput)
        .catch(stop)
        .finally(() => child.stdout.resume());
    });
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      stderr = (stderr + text).slice(-KEPT_ERRORS);
    });
    // It may stop before having read everything: its exit code says why.
    child.stdin.on('error', () => undefined);
    child.on('error', (error) => {
      failure ??= error;
      if (child.pid === undefined) reject(failure);
    });
    child.on('close', (code) => {
      options.then?.destroy();
      if (failure) reject(failure);
      else resolve({ code, stderr });
    });
    if (options.then) {
      child.stdin.write(options.input ?? '');
      options.then.on('error', stop);
      options.then.pipe(child.stdin);
    } else child.stdin.end(options.input ?? '');
  });
}
