import { lstat, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { isMissing } from '../storage/files';
import type { Project } from '../projects/project';

/** About six thousand words: more than most local models can keep in mind. */
const MAXIMUM_TEXT = 24_000;
const MAXIMUM_FILE = 1024 * 1024;

/** Cuts between two lines, and says so: a model must not take the cut for a deletion. */
export function shorten(text: string, maximum: number): string {
  if (text.length <= maximum) return text;
  const end = text.lastIndexOf('\n', maximum);
  const kept = text.slice(0, end === -1 ? maximum : end);
  const left = text.slice(kept.length).split('\n').length - 1;
  return `${kept}\n[… ${left} more lines left out]`;
}

/** Shares the room between the files, so that a large one does not hide all the others. */
export function composeDiff(files: readonly { path: string; diff: string }[]): string {
  const names = shorten(files.map((file) => `- ${file.path}`).join('\n'), MAXIMUM_TEXT / 4);
  const parts: string[] = [];
  let room = MAXIMUM_TEXT - names.length;
  const bySize = [...files].sort((a, b) => a.diff.length - b.diff.length);
  for (const [index, file] of bySize.entries()) {
    const share = Math.floor(room / (bySize.length - index));
    if (share < 200) break;
    const text = shorten(file.diff, share);
    parts.push(text);
    room -= text.length;
  }
  return `Files:\n${names}\n\nChanges:\n${parts.join('\n')}`;
}

/** A new file, as a diff would show it. */
async function added(root: string, file: string): Promise<string> {
  const full = path.join(root, file);
  let content: Buffer;
  try {
    const info = await lstat(full);
    if (info.isSymbolicLink()) content = Buffer.from(await readlink(full));
    else if (!info.isFile()) return '';
    else if (info.size > MAXIMUM_FILE) return `new file ${file} (large)`;
    else content = await readFile(full);
  } catch (error) {
    if (isMissing(error)) return '';
    throw error;
  }
  if (content.includes(0)) return `new file ${file} (binary)`;
  const lines = content.toString('utf8').trimEnd().split(/\r?\n/);
  return `new file ${file}\n${lines.map((line) => `+${line}`).join('\n')}`;
}

/**
 * What a public commit made now would change, as text. The same checks as before a commit come
 * first, and the text itself is checked last: when one of them objects, there is no text at all.
 */
export async function publicDiff(project: Project, signal?: AbortSignal): Promise<string> {
  const { repo, record, deny } = project;
  const refuse = (): never => {
    throw new DoublePushError('blocked', 'A check objects: nothing was given to the AI.');
  };
  if (record.publicRemote === null)
    throw new DoublePushError('ai-nothing', 'There is no public side.');
  if (record.hold !== null) refuse();
  const guard = await project.guard(signal);
  if ((await guard.checkBeforeCommit('')).blocking.length > 0) refuse();

  const changes = await repo.changes();
  const head = await repo.head();
  const empty = await repo.git(['hash-object', '-t', 'tree', '--stdin'], { input: '' });
  const base = head ?? empty.stdout.toString('utf8').trim();
  const files: { path: string; diff: string }[] = [];
  for (const { path: file, kind } of changes) {
    if (deny.match(file) !== undefined) refuse();
    if (kind === 'untracked') {
      files.push({ path: file, diff: await added(repo.root, file) });
      continue;
    }
    const options = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];
    const args = ['--literal-pathspecs', 'diff', ...options, '--ignore-submodules=dirty', base];
    const { stdout } = await repo.git([...args, '--', file]);
    files.push({ path: file, diff: stdout.subarray(0, MAXIMUM_FILE).toString('utf8') });
  }
  if (files.length === 0) throw new DoublePushError('ai-nothing', 'Nothing would be published.');
  const text = composeDiff(files);
  // A file may have changed since the check. This is exactly what leaves.
  const last = guard.checkReleaseNotes(text);
  if (last.blocking.length + last.accepted.length > 0) refuse();
  return text;
}
