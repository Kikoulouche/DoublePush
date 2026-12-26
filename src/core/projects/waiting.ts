import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { RunGit } from '../git/objects';
import type { Project } from './project';

const MAXIMUM_FILES = 2000;

/** When some commits were made. */
export async function commitTimes(git: RunGit, oids: ReadonlySet<string>): Promise<number[]> {
  if (oids.size === 0) return [];
  const args = ['log', '--no-walk=unsorted', '--stdin', '--format=%ct'];
  const { stdout } = await git(args, { input: [...oids].join('\n') + '\n' });
  const lines = stdout.toString('utf8').split('\n');
  return lines.filter((line) => line !== '').map((line) => Number(line) * 1000);
}

/**
 * Since when the oldest work of a project waits to be sent. undefined: nothing waits.
 * A project that was left alone for a month, then changed a minute ago, has waited a minute.
 */
export async function waitingSince(
  { repo }: { repo: Pick<Project['repo'], 'root'> },
  changed: readonly string[],
  /** Of the commits no server has. */
  unsent: { times: readonly number[]; lastSend: string | null },
  now = Date.now(),
): Promise<number | undefined> {
  if (changed.length === 0 && unsent.times.length === 0) return undefined;
  const times = [now, ...unsent.times];
  for (const file of [...new Set(changed)].slice(0, MAXIMUM_FILES)) {
    const full = path.join(repo.root, file);
    // A deletion leaves its date on the folder.
    const info = await stat(full).catch(() => stat(path.dirname(full)).catch(() => undefined));
    if (info) times.push(info.mtimeMs);
  }
  const last = unsent.lastSend === null ? 0 : Date.parse(unsent.lastSend);
  // A copied file keeps an old date: it cannot have waited since before the last send.
  return Math.max(Math.min(...times), last);
}
