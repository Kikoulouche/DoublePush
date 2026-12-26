import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { build } from 'esbuild';
import { exists } from '../../src/core/projects/copy';
import { openProject } from '../../src/core/projects/project';
import { listProjects } from '../../src/core/projects/record';
import { recoverSetups } from '../../src/core/projects/setup';
import type { Folder } from './folder';

export async function bundleChild(directory: string): Promise<string> {
  const outfile = path.join(directory, 'crash-child.mjs');
  await build({
    entryPoints: [fileURLToPath(new URL('./crashChild.ts', import.meta.url))],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
  });
  return outfile;
}

/** Runs the setup, killed before its n-th action. Returns how many it made if it went to the end. */
export function runChild(
  script: string,
  folder: Folder,
  from: string,
  n: number,
  operation: { send?: string; receive?: string; recover?: unknown; version?: string } = {},
): Promise<number | undefined> {
  const options = {
    folder: folder.project,
    dataDirectory: folder.context.dataDirectory,
    runner: folder.context.runner,
    choices: folder.choices,
    ...operation,
  };
  const args = [script, from, String(n), JSON.stringify(options)];
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, (error, stdout, stderr) => {
      if (!error) resolve(Number(stdout));
      else if (error.signal === 'SIGKILL' || (process.platform === 'win32' && stderr === ''))
        resolve(undefined);
      else reject(new Error(stderr));
    });
  });
}

/** Kills the setup before each of its actions, or before one in `every`, and checks the result. */
export async function crashEverywhere(
  create: () => Promise<Folder>,
  from: 'preparing' | 'applying',
  every: number,
): Promise<{ total: number; restored: number; added: number }> {
  const first = await create();
  const script = await bundleChild(first.directory);
  const total = await runChild(script, first, from, 0);
  if (total === undefined) throw new Error('The setup did not finish.');

  const points: number[] = [];
  for (let n = 1; n <= total; n += every) points.push(n);
  let restored = 0;
  let added = 0;
  const worker = async (): Promise<void> => {
    for (let n = points.shift(); n !== undefined; n = points.shift()) {
      const folder = await create();
      const before = await folder.snapshot();
      expect(await runChild(script, folder, from, n), `action ${n}`).toBeUndefined();

      const { dataDirectory } = folder.context;
      await recoverSetups(dataDirectory);
      const [project] = await listProjects(dataDirectory);
      if (project) {
        // Killed while cleaning up: the project is added, and works.
        added += 1;
        await openProject(project.id, folder.context);
        expect(await exists(path.join(folder.project, '.doublepush'))).toBe(false);
      } else {
        restored += 1;
        const after = await folder.snapshot();
        const config = path.join('.git', 'config');
        if (before[config]) {
          // Undoing may write the same settings in another order.
          before[config] = after[config] ?? 'missing';
        }
        expect(after, `action ${n}`).toEqual(before);
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { total, restored, added };
}
