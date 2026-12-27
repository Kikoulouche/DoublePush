import { copyFile, lstat, mkdir, readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { DoublePushError } from '../errors';
import { filesOf, LOAD_ANY_NAME } from '../git/merge';
import { isOid, isSubmodule, type RunGit, type TreeEntry } from '../git/objects';
import { joinNul, splitNul } from '../git/run';
import { copyVerified, exists, removeFolder, renamePatiently, stamp } from '../projects/copy';
import { assertSafeNames, impossibleNames } from '../projects/names';
import type { Project } from '../projects/project';
import { privateDirectory, readJson, renameWhenFree, writeJson } from '../storage/files';

const oid = z.string().refine(isOid);

/**
 * Written before the first file is replaced. Each file is replaced in one step, so after a crash
 * every one of them is either the old or the new one: the rest is done at the next start.
 */
export const receiveSchema = z.strictObject({
  version: z.literal(1),
  /** Commits of the complete repository. from: null when it had none. */
  from: oid.nullable(),
  to: oid,
  /** Where .git goes, and where it was. null: it stays where it is. */
  publicFrom: oid.nullable(),
  publicTo: oid.nullable(),
  /** Patterns of files that leave the repository but must stay on the disk. */
  exclusions: z.array(z.string()),
});

export type ReceivePlan = Omit<z.infer<typeof receiveSchema>, 'version'>;

export interface Applied {
  /** Files created, changed or deleted in the folder. */
  changed: number;
  /** Files that were in the way and were in no commit: moved there, never lost. */
  aside: string[];
  asideFolder: string | null;
  /** Files this system cannot hold. They stay in the repositories. */
  impossible: string[];
}

type State = { mtimeMs: number; size: number; ino: number; folder: boolean } | undefined;

async function stateOf(file: string): Promise<State> {
  try {
    const info = await lstat(file);
    const { mtimeMs, size, ino } = info;
    return { mtimeMs, size, ino, folder: info.isDirectory() };
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

const sameState = (a: State, b: State): boolean =>
  a?.mtimeMs === b?.mtimeMs && a?.size === b?.size && a?.ino === b?.ino;

/** Files that differ from an index. Missing ones are among them. */
async function differing(git: RunGit, env: Record<string, string> = {}): Promise<Set<string>> {
  await git(['update-index', '-q', '--refresh'], { env, okCodes: [1] });
  const args = ['diff-files', '--name-only', '--no-ext-diff', '--ignore-submodules=all', '-z'];
  return new Set(splitNul((await git(args, { env })).stdout));
}

/** Marks files that cannot exist here, so that their absence is not taken for a deletion. */
export async function markImpossible(git: RunGit, files: readonly string[]): Promise<void> {
  const input = joinNul(files);
  if (input !== '')
    await git([...LOAD_ANY_NAME, 'update-index', '-z', '--skip-worktree', '--stdin'], { input });
}

class Folder {
  private readonly root: string;
  private readonly asideFolder: string;
  readonly aside: string[] = [];

  constructor(root: string, asideFolder: string) {
    this.root = root;
    this.asideFolder = asideFolder;
  }

  get usedAsideFolder(): string | null {
    return this.aside.length > 0 ? this.asideFolder : null;
  }

  /** Moves away what no commit holds. The data folder may be on another disk. */
  async setAside(file: string): Promise<void> {
    const from = path.join(this.root, file);
    const to = path.join(this.asideFolder, file);
    await privateDirectory(this.asideFolder);
    await mkdir(path.dirname(to), { recursive: true });
    const info = await lstat(from);
    try {
      await renameWhenFree(from, to);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV')) throw error;
      if (info.isFile()) await copyFile(from, to);
      else await copyVerified(from, to);
      await removeFolder(from);
    }
    this.aside.push(file);
  }

  /** Every parent must be a real folder: writing through a link would leave the project. */
  async makeParents(file: string): Promise<void> {
    const parts = path.dirname(file).split('/');
    if (parts[0] === '.') return;
    for (let length = 1; length <= parts.length; length += 1) {
      const parent = parts.slice(0, length).join('/');
      const full = path.join(this.root, parent);
      const state = await stateOf(full);
      if (state && !state.folder) await this.setAside(parent);
      if (!state?.folder) await mkdir(full);
    }
  }

  /** Whether a path goes through a link, or through something that is not a folder. */
  async isReachable(file: string): Promise<boolean> {
    const parts = file.split('/');
    for (let length = 1; length < parts.length; length += 1)
      if (!(await stateOf(path.join(this.root, ...parts.slice(0, length))))?.folder) return false;
    return true;
  }

  async removeEmptyParents(file: string): Promise<void> {
    for (
      let parent = path.posix.dirname(file);
      parent !== '.';
      parent = path.posix.dirname(parent)
    ) {
      const full = path.join(this.root, parent);
      if ((await readdir(full).catch(() => ['?'])).length > 0) return;
      await rmdir(full);
    }
  }
}

const same = (a: TreeEntry | undefined, b: TreeEntry | undefined): boolean =>
  a?.oid === b?.oid && a?.mode === b?.mode;

async function applyFiles(
  project: Project,
  plan: ReceivePlan,
  platform: NodeJS.Platform,
): Promise<Applied> {
  const { complete, repo, store } = project;
  const { root } = complete;
  const { git } = complete;
  const from = plan.from === null ? new Map<string, TreeEntry>() : await filesOf(git, plan.from);
  const to = await filesOf(git, plan.to);
  assertSafeNames(to.keys());
  const impossible = new Set(impossibleNames([...to.keys()], platform));

  const workspace = path.join(root, '.doublepush', 'receive');
  const temporary = path.join(store.directory, 'receive');
  await removeFolder(workspace);
  await removeFolder(temporary);
  await privateDirectory(path.dirname(workspace));
  await privateDirectory(workspace);
  await privateDirectory(temporary);
  try {
    // What is not as it was recorded has been changed since.
    const unlikeFrom = await differing(git);

    // Private files are written as they are, public ones with the line endings of this machine.
    const publicCommit = plan.publicTo ?? plan.publicFrom;
    const published =
      publicCommit === null
        ? new Set<string>()
        : new Set((await filesOf(repo.git, publicCommit)).keys());
    await complete.keepBytesOf([...to.keys()].filter((file) => !published.has(file)));

    const env = { GIT_INDEX_FILE: path.join(temporary, 'new.index') };
    await git([...LOAD_ANY_NAME, 'read-tree', plan.to], { env });
    const unlikeTo = await differing(git, env);

    const touched = [...new Set([...from.keys(), ...to.keys()])].filter(
      (file) => !same(from.get(file), to.get(file)) && !impossible.has(file),
    );
    const isLink = (entry: TreeEntry | undefined): boolean =>
      entry !== undefined && isSubmodule(entry);
    const files = touched.filter((file) => !isLink(from.get(file)) && !isLink(to.get(file)));
    const leaving = files.filter((file) => !to.has(file));
    // Where case does not matter, the file about to be deleted looks like the one that replaces it.
    const renamed = new Set(platform === 'win32' ? leaving.map((file) => file.toLowerCase()) : []);
    const writes = files.filter(
      (file) => to.has(file) && (unlikeTo.has(file) || renamed.has(file.toLowerCase())),
    );
    const kept = await complete.excludedAmong(leaving, plan.exclusions);
    const deletions = leaving.filter((file) => !kept.has(file));
    const states = new Map<string, State>();
    for (const file of [...writes, ...deletions])
      states.set(file, await stateOf(path.join(root, file)));

    // Everything is prepared on the same disk, then each file takes its place in one step.
    if (writes.length > 0)
      await complete.gitIn(workspace, ['checkout-index', '-z', '--stdin'], {
        env,
        input: joinNul(writes),
      });

    const folder = new Folder(root, path.join(store.backups, `${stamp()}-fichiers`));
    /** Only what a commit of the complete repository holds may disappear. */
    const clear = async (file: string): Promise<void> => {
      const now = await stateOf(path.join(root, file));
      if (!now) return;
      const recorded =
        from.has(file) && !unlikeFrom.has(file) && !now.folder && sameState(now, states.get(file));
      if (!recorded) await folder.setAside(file);
    };
    let changed = 0;
    for (const file of deletions) {
      if (!(await folder.isReachable(file))) continue;
      await clear(file);
      await rm(path.join(root, file), { force: true });
      await folder.removeEmptyParents(file);
      changed += 1;
    }
    for (const file of writes) {
      await folder.makeParents(file);
      await clear(file);
      await renamePatiently(path.join(workspace, file), path.join(root, file));
      changed += 1;
    }
    return {
      changed,
      aside: folder.aside,
      asideFolder: folder.usedAsideFolder,
      impossible: [...impossible],
    };
  } finally {
    await removeFolder(workspace);
    await removeFolder(temporary);
    const parent = path.dirname(workspace);
    if ((await readdir(parent).catch(() => ['?'])).length === 0) await rmdir(parent);
  }
}

/** The index and the branch follow the files. Nothing here can lose work. */
async function moveReferences(
  project: Project,
  plan: ReceivePlan,
  impossible: readonly string[],
): Promise<void> {
  const { complete, repo } = project;
  await complete.git([...LOAD_ANY_NAME, 'read-tree', plan.to]);
  await markImpossible(complete.git, impossible);
  await complete.git(['update-index', '-q', '--refresh'], { okCodes: [1] });
  await complete.git(['update-ref', `refs/heads/${await complete.branch()}`, plan.to]);

  if (plan.publicTo === null) return;
  const head = (await repo.head()) ?? null;
  // Someone committed in the meantime: the next reception will deal with it.
  if (head !== plan.publicFrom && head !== plan.publicTo) return;
  await repo.git([...LOAD_ANY_NAME, 'reset', '--mixed', '--quiet', plan.publicTo]);
  const tracked = new Set(await repo.trackedPaths());
  await markImpossible(
    repo.git,
    impossible.filter((file) => tracked.has(file)),
  );
}

/** Brings the folder and both repositories to a new state, from the one that was just recorded. */
export async function applyPlan(
  project: Project,
  plan: ReceivePlan,
  platform: NodeJS.Platform = process.platform,
): Promise<Applied> {
  const { store } = project;
  await writeJson(store.receive, { version: 1, ...plan });
  const applied = await applyFiles(project, plan, platform);
  await moveReferences(project, plan, applied.impossible);
  await rm(store.receive, { force: true });
  return applied;
}

/** Finishes what a crash interrupted. To be called before anything reads the folder. */
export async function resumeReceive(
  project: Project,
  platform: NodeJS.Platform = process.platform,
): Promise<Applied | undefined> {
  const pending = await readJson(project.store.receive, receiveSchema);
  if (!pending) return undefined;
  if (!(await exists(project.complete.root)))
    throw new DoublePushError('folder-missing', 'The folder of the project was not found.');
  const { from, to, publicFrom, publicTo, exclusions } = pending;
  return applyPlan(project, { from, to, publicFrom, publicTo, exclusions }, platform);
}
