import { createHash } from 'node:crypto';
import { DoublePushError } from '../errors';
import { isOid, listTree, type RunGit, type TreeEntry } from './objects';
import { joinNul, splitNul } from './run';

/** One version of a file in conflict. null: this side deleted it, or never had it. */
export interface Version {
  mode: string;
  oid: string;
}

export interface FileConflict {
  /** Changes as soon as one of the versions does. */
  id: string;
  path: string;
  base: Version | null;
  mine: Version | null;
  theirs: Version | null;
  /** Both versions in one file, between marks. */
  marked: Version | null;
}

export interface MergeResult {
  /** With conflict markers in the files that need a decision. */
  tree: string;
  conflicts: FileConflict[];
}

/**
 * Git for Windows refuses to load names that Windows cannot hold, and with them the whole tree.
 * They are left out one by one instead: see `impossibleNames`. Dangerous names are refused by
 * `assertSafeNames`, on every system.
 */
export const LOAD_ANY_NAME: readonly string[] =
  process.platform === 'win32' ? ['-c', 'core.protectNTFS=false'] : [];

/**
 * Git writes these names in the marks, and after a "~" when a file and a folder want the same
 * path. Commit numbers there would change from one try to the next, and so would the conflicts.
 */
const MINE = 'this-machine';
const THEIRS = 'other-side';

/** Merges two commits without touching any file or index. */
export async function mergeTrees(
  git: RunGit,
  mine: string,
  theirs: string,
  base?: string,
): Promise<MergeResult> {
  const names = [`refs/${MINE}`, `refs/${THEIRS}`] as const;
  try {
    await git(['update-ref', names[0], mine]);
    await git(['update-ref', names[1], theirs]);
    const { stdout } = await git(
      [
        // A folder renamed on one side must not move the new files of the other.
        '-c',
        'merge.directoryRenames=false',
        'merge-tree',
        '--write-tree',
        '-z',
        '--no-messages',
        ...(base === undefined ? ['--allow-unrelated-histories'] : [`--merge-base=${base}`]),
        MINE,
        THEIRS,
      ],
      { okCodes: [1] },
    );
    return await readMerge(git, stdout);
  } finally {
    for (const name of names) await git(['update-ref', '-d', name]);
  }
}

async function readMerge(git: RunGit, stdout: Buffer): Promise<MergeResult> {
  const [tree = '', ...lines] = splitNul(stdout);
  if (!isOid(tree)) throw new DoublePushError('git-failed', 'Unexpected merge-tree output.');
  const files = new Map<string, Record<'1' | '2' | '3', Version | null>>();
  for (const line of lines) {
    const found = /^(\d{6}) ([0-9a-f]+) ([123])\t([^]+)$/.exec(line);
    if (!found) continue;
    const [, mode = '', oid = '', stage, path = ''] = found;
    const versions = files.get(path) ?? { '1': null, '2': null, '3': null };
    versions[stage as '1' | '2' | '3'] = { mode, oid };
    files.set(path, versions);
  }
  const merged = files.size === 0 ? undefined : await filesOf(git, tree);
  const conflicts = [...files].map(([path, versions]): FileConflict => {
    const { '1': base_, '2': mine_, '3': theirs_ } = versions;
    const id = createHash('sha256')
      .update(JSON.stringify([path, versions]))
      .digest('hex');
    const entry = merged?.get(path);
    const marked = entry ? { mode: entry.mode, oid: entry.oid } : null;
    return { id, path, base: base_, mine: mine_, theirs: theirs_, marked };
  });
  return { tree, conflicts };
}

/** A tree with some of its files replaced, or removed (null). */
export async function changeTree(
  git: RunGit,
  tree: string,
  changes: ReadonlyMap<string, Version | null>,
  indexFile: string,
): Promise<string> {
  if (changes.size === 0) return tree;
  const env = { GIT_INDEX_FILE: indexFile };
  await git([...LOAD_ANY_NAME, 'read-tree', tree], { env });
  const zero = '0'.repeat(tree.length);
  // Removals first: a file may take the place of a folder.
  const lines = [...changes]
    .sort(([, a], [, b]) => Number(a !== null) - Number(b !== null))
    .map(([path, version]) =>
      version ? `${version.mode} ${version.oid}\t${path}` : `0 ${zero}\t${path}`,
    );
  await git([...LOAD_ANY_NAME, 'update-index', '-z', '--index-info'], {
    env,
    input: joinNul(lines),
  });
  return (await git(['write-tree'], { env })).stdout.toString('utf8').trim();
}

export async function treeOf(git: RunGit, commit: string): Promise<string> {
  return (await git(['rev-parse', '--verify', `${commit}^{tree}`])).stdout.toString('utf8').trim();
}

export async function filesOf(git: RunGit, commit: string): Promise<Map<string, TreeEntry>> {
  return new Map((await listTree(git, commit)).map((entry) => [entry.path, entry]));
}

/** The commit both histories come from, the second one being a set of commits. */
export async function commonAncestor(
  git: RunGit,
  commit: string,
  others: readonly string[],
): Promise<string | undefined> {
  if (others.length === 0) return undefined;
  const { stdout } = await git(['merge-base', commit, ...others], { okCodes: [1] });
  const oid = stdout.toString('utf8').trim();
  return isOid(oid) ? oid : undefined;
}

export async function isAncestor(git: RunGit, older: string, newer: string): Promise<boolean> {
  return (await git(['merge-base', '--is-ancestor', older, newer], { okCodes: [1] })).code === 0;
}

const MAXIMUM_HISTORY = 1000;

/**
 * The public commits that a private history was made with, the most recent first. A private commit
 * says so in its last line; those of a history that was public at first are their own proof.
 */
export async function publicCommitsOf(git: RunGit, tip: string): Promise<string[]> {
  const format = '%H%x1f%(trailers:key=Commit-Public,valueonly,separator=%x2C)';
  const { stdout } = await git([
    'log',
    `--max-count=${MAXIMUM_HISTORY}`,
    `--format=${format}`,
    tip,
    '--',
  ]);
  return stdout
    .toString('utf8')
    .split('\n')
    .flatMap((line) => {
      const [oid = '', trailer = ''] = line.split('\x1f');
      return [trailer.split(',').at(-1)?.trim() ?? '', oid];
    })
    .filter(isOid);
}
