import { spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import path from 'node:path';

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
