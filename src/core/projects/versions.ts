import { copyFile, lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { isOid } from '../git/objects';
import { splitNul } from '../git/run';
import { isMissing, privateDirectory, writeInProject } from '../storage/files';
import { withLock } from '../storage/lock';
import { stamp } from './copy';
import { insideProject } from './explain';
import type { Project } from './project';

/** A version of a file, kept by the private side. */
export interface FileVersion {
  /** The commit that recorded it. */
  commit: string;
  at: string;
  subject: string;
  /** null: the file was deleted there. */
  size: number | null;
  /** The file of the folder is exactly this one. */
  current: boolean;
}

export interface CommitFile {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
}

const LIMIT = 100;
const REGULAR = /^100(644|755)$/;

interface Entry {
  mode: string;
  oid: string;
  size: number;
}

async function entryOf(
  { complete }: Project,
  commit: string,
  file: string,
): Promise<Entry | undefined> {
  const args = ['--literal-pathspecs', 'ls-tree', '-l', '-z', '--full-tree', commit, '--', file];
  const [line = ''] = splitNul((await complete.git(args)).stdout);
  const [, mode = '', type = '', oid = '', size = '', name = ''] =
    /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t(.*)$/s.exec(line) ?? [];
  return type === 'blob' && name === file ? { mode, oid, size: Number(size) } : undefined;
}

/** The object Git would record for the file as it is now. */
async function currentOid({ complete, repo }: Project, file: string): Promise<string | undefined> {
  try {
    if (!(await lstat(path.join(repo.root, file))).isFile()) return undefined;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  return (await complete.git(['hash-object', '--', file])).stdout.toString('utf8').trim();
}

/** Every version of a file the private side has, the most recent first. */
export async function fileVersions(project: Project, wanted: string): Promise<FileVersion[]> {
  const { complete, repo } = project;
  const file = insideProject(repo.root, wanted);
  if ((await complete.head()) === undefined) return [];
  const { stdout } = await complete.git([
    '--literal-pathspecs',
    'log',
    `--max-count=${LIMIT}`,
    '--full-history',
    '--diff-merges=first-parent',
    '--name-only',
    '--no-renames',
    '--format=%x1e%H%x1f%ct%x1f%s%x1f',
    'HEAD',
    '--',
    file,
  ]);
  const now = await currentOid(project, file);
  const versions: FileVersion[] = [];
  let last: string | undefined;
  for (const record of stdout.toString('utf8').split('\x1e')) {
    const [commit = '', at = '', subject = '', files = ''] = record.split('\x1f');
    // A merge that changed nothing here is listed without any name.
    if (!isOid(commit) || files.trim() === '') continue;
    const entry = await entryOf(project, commit, file);
    const key = entry ? `${entry.mode} ${entry.oid}` : '';
    if (key === last) continue;
    last = key;
    versions.push({
      commit,
      at: new Date(Number(at) * 1000).toISOString(),
      subject,
      size: entry?.size ?? null,
      current: entry !== undefined && entry.oid === now,
    });
  }
  return versions;
}

/** The files a private commit changed. Their content is not read. */
export async function commitFiles(project: Project, commit: string): Promise<CommitFile[]> {
  await assertKnown(project, commit);
  const { stdout } = await project.complete.git([
    'diff-tree',
    '-r',
    '-z',
    '--root',
    '--no-commit-id',
    '--name-status',
    '--no-renames',
    '--diff-merges=first-parent',
    commit,
  ]);
  const fields = splitNul(stdout);
  const files: CommitFile[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [letter = '', name = ''] = fields.slice(at, at + 2);
    files.push({
      path: name,
      kind: letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'modified',
    });
  }
  return files;
}

/** Only a commit of the history the user sees can be read. */
async function assertKnown({ complete }: Project, commit: string): Promise<void> {
  if (isOid(commit)) {
    const args = ['merge-base', '--is-ancestor', commit, 'HEAD'];
    if ((await complete.git(args, { okCodes: [1, 128] })).code === 0) return;
  }
  throw new DoublePushError('invalid-input', 'Unknown version.');
}

/** Writing through a link would leave the project. */
async function makeParents(root: string, file: string): Promise<void> {
  const parts = path.posix.dirname(file).split('/');
  let folder = root;
  for (const part of parts[0] === '.' ? [] : parts) {
    folder = path.join(folder, part);
    try {
      if (!(await lstat(folder)).isDirectory())
        throw new DoublePushError('file-in-the-way', 'A file or a link is in the way.');
    } catch (error) {
      if (!isMissing(error)) throw error;
      await mkdir(folder);
    }
  }
}

/**
 * Puts a file back as it was. The one it replaces is copied first: it may be in no commit.
 * Returns the folder of that copy, or null when there was nothing to replace.
 */
export async function restoreFile(
  project: Project,
  wanted: { path: string; commit: string },
): Promise<{ backup: string | null }> {
  const { complete, repo, store } = project;
  const file = insideProject(repo.root, wanted.path);
  if (/^\.(git|doublepush)$/i.test(file.split('/')[0] ?? ''))
    throw new DoublePushError('invalid-input', 'This file cannot be restored.');
  return withLock(store.lock, async () => {
    await assertKnown(project, wanted.commit);
    const entry = await entryOf(project, wanted.commit, file);
    if (!entry) throw new DoublePushError('invalid-input', 'The file is not in this version.');
    if (!REGULAR.test(entry.mode))
      throw new DoublePushError('unsafe-content', 'A link cannot be restored.');
    const args = ['cat-file', '--filters', `--path=${file}`, entry.oid];
    const { stdout: content } = await complete.git(args);

    const full = path.join(repo.root, file);
    await makeParents(repo.root, file);
    let backup: string | null = null;
    let mode = entry.mode === '100755' ? 0o755 : 0o644;
    try {
      const info = await lstat(full);
      if (!info.isFile()) throw new DoublePushError('file-in-the-way', 'Something is in the way.');
      // A .env only its owner can read must stay so.
      mode = info.mode & 0o777;
      backup = path.join(store.backups, `${stamp()}-fichiers`);
      const copy = path.join(backup, file);
      await privateDirectory(backup);
      await mkdir(path.dirname(copy), { recursive: true });
      await copyFile(full, copy);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    await writeInProject(repo.root, file, content, mode);
    return { backup };
  });
}
