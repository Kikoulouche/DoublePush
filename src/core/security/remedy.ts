import path from 'node:path';
import type { PublicRepo } from '../git/publicRepo';
import { DoublePushError } from '../errors';
import { readIfPresent, writeInProject } from '../storage/files';
import type { Finding } from './findings';

/**
 * ignore: add the file to .gitignore.
 * untrack: take it out of the public side as well. The file itself stays.
 * accept: false alarm, for this exact content.
 */
export type Remedy = 'ignore' | 'untrack' | 'accept';

/** The file a finding is about, when changing how it is tracked would solve it. */
function fileOf({ place }: Finding): string | undefined {
  // Inside a commit already made, the file as it is now no longer matters.
  if ((place.kind !== 'file' && place.kind !== 'path') || place.commit !== undefined)
    return undefined;
  return place.path;
}

export function remediesFor(finding: Finding, tracked: ReadonlySet<string>): Remedy[] {
  const file = fileOf(finding);
  if (file === undefined) return ['accept'];
  return [tracked.has(file) ? 'untrack' : 'ignore', 'accept'];
}

/** A .gitignore line that matches this path and nothing else. */
export const ignorePattern = (file: string): string =>
  '/' + file.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ');

async function addToGitignore(repo: PublicRepo, file: string): Promise<void> {
  if (/[\r\n]/.test(file)) throw new DoublePushError('invalid-input', 'Unsupported file name.');
  const target = path.join(repo.root, '.gitignore');
  const before = (await readIfPresent(target)) ?? '';
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const pattern = ignorePattern(file);
  if (before.split(/\r?\n/).includes(pattern)) return;
  const start = before === '' || before.endsWith('\n') ? before : before + eol;
  await writeInProject(repo.root, '.gitignore', `${start}${pattern}${eol}`, 0o644);
}

/** Keeps a file away from the public side. It stays on the disk, and on the private side. */
export async function keepPrivate(repo: PublicRepo, finding: Finding): Promise<void> {
  const file = fileOf(finding);
  if (file === undefined) throw new DoublePushError('invalid-input', 'This is not about a file.');
  await addToGitignore(repo, file);
  if ((await repo.trackedPaths()).includes(file))
    await repo.git(['--literal-pathspecs', 'rm', '--cached', '--quiet', '--', file]);
}
