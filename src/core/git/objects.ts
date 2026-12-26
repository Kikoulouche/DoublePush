import { DoublePushError } from '../errors';
import { runGit, splitNul, streamGit, type GitOptions } from './run';

export const ZERO_OID = /^0+$/;
export const isOid = (text: string): boolean => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(text);

export type RunGit = (
  args: readonly string[],
  options?: Omit<GitOptions, 'cwd'>,
) => ReturnType<typeof runGit>;

export interface GitObject {
  oid: string;
  type: string;
  size: number;
  /** Undefined when the object is larger than the limit. */
  content?: Buffer;
}

/** Reads the type and size of objects. A missing object is an error: it cannot be checked. */
async function describe(
  git: RunGit,
  oids: readonly string[],
): Promise<{ oid: string; type: string; size: number }[]> {
  if (oids.length === 0) return [];
  const { stdout } = await git(['cat-file', '--batch-check'], { input: oids.join('\n') + '\n' });
  return stdout
    .toString('utf8')
    .trimEnd()
    .split('\n')
    .map((line) => {
      const [oid = '', type = '', size = ''] = line.split(' ');
      if (!isOid(oid) || !/^\d+$/.test(size))
        throw new DoublePushError('check-failed', `Unreadable Git object: ${line}`);
      return { oid, type, size: Number(size) };
    });
}

/** Streams objects one by one, so that a long history does not fill the memory. */
export async function readObjects(
  git: RunGit,
  gitOptions: { prefix: readonly string[]; cwd: string; signal?: AbortSignal | undefined },
  oids: Iterable<string>,
  maxSize: number,
  onObject: (object: GitObject) => void,
): Promise<void> {
  const all = await describe(git, [...new Set(oids)]);
  for (const item of all) if (item.size > maxSize) onObject(item);
  const wanted = all.filter((item) => item.size <= maxSize);
  if (wanted.length === 0) return;

  let received = 0;
  let header = '';
  let current: { oid: string; type: string; size: number } | undefined;
  let parts: Buffer[] = [];
  let missing = 0;

  const consume = (chunk: Buffer): void => {
    let offset = 0;
    while (offset < chunk.length) {
      if (!current) {
        const newline = chunk.indexOf(10, offset);
        if (newline === -1) {
          header += chunk.toString('latin1', offset);
          return;
        }
        header += chunk.toString('latin1', offset, newline);
        offset = newline + 1;
        const [oid = '', type = '', size = ''] = header.split(' ');
        header = '';
        if (!isOid(oid) || !/^\d+$/.test(size))
          throw new DoublePushError('check-failed', 'Unexpected answer from git cat-file.');
        current = { oid, type, size: Number(size) };
        missing = current.size + 1; // followed by a newline
      }
      const take = Math.min(missing, chunk.length - offset);
      parts.push(chunk.subarray(offset, offset + take));
      offset += take;
      missing -= take;
      if (missing === 0) {
        const content = Buffer.concat(parts).subarray(0, current.size);
        onObject({ ...current, content });
        received += 1;
        current = undefined;
        parts = [];
      }
    }
  };

  await streamGit(
    [...gitOptions.prefix, 'cat-file', '--batch'],
    {
      cwd: gitOptions.cwd,
      signal: gitOptions.signal,
      input: wanted.map((item) => item.oid).join('\n') + '\n',
    },
    consume,
  );
  if (received !== wanted.length)
    throw new DoublePushError('check-failed', 'Some Git objects could not be read.');
}

export interface TreeEntry {
  path: string;
  mode: string;
  oid: string;
}

export interface Introduction extends TreeEntry {
  commit: string;
}

/** Every (path, content) a list of commits introduces, compared with each of their parents. */
export async function introducedBy(
  git: RunGit,
  commits: readonly string[],
): Promise<Introduction[]> {
  if (commits.length === 0) return [];
  const { stdout } = await git(
    ['diff-tree', '--stdin', '-r', '-m', '--root', '--raw', '-z', '--no-renames', '--no-abbrev'],
    { input: commits.join('\n') + '\n' },
  );
  const tokens = splitNul(stdout);
  const found: Introduction[] = [];
  let commit = '';
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (!token.startsWith(':')) {
      if (!isOid(token)) throw new DoublePushError('check-failed', 'Unexpected diff-tree output.');
      commit = token;
      continue;
    }
    const [, mode = '', , oid = '', status = ''] = token.slice(1).split(' ');
    index += 1;
    const path = tokens[index];
    if (path === undefined || !isOid(oid))
      throw new DoublePushError('check-failed', 'Unexpected diff-tree output.');
    if (status !== 'D') found.push({ commit, path, mode, oid });
  }
  return found;
}

/** The complete tree of a commit. */
export async function listTree(git: RunGit, commit: string): Promise<TreeEntry[]> {
  const { stdout } = await git(['ls-tree', '-r', '-z', '--full-tree', commit]);
  return splitNul(stdout).map((line) => {
    const tab = line.indexOf('\t');
    const [mode = '', , oid = ''] = line.slice(0, tab).split(' ');
    return { mode, oid, path: line.slice(tab + 1) };
  });
}

/** Everything in the index, conflicts included. */
export async function listIndex(git: RunGit): Promise<TreeEntry[]> {
  const { stdout } = await git(['ls-files', '-s', '-z']);
  return splitNul(stdout).map((line) => {
    const tab = line.indexOf('\t');
    const [mode = '', oid = ''] = line.slice(0, tab).split(' ');
    return { mode, oid, path: line.slice(tab + 1) };
  });
}

export const isSubmodule = (entry: { mode: string }): boolean => entry.mode === '160000';
