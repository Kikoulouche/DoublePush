import type { Language } from '../../i18n/languages';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readdir, realpath, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { withCredentials } from '../credentials/server';
import { DoublePushError } from '../errors';
import { CompleteRepo, REMOTE } from '../git/completeRepo';
import { DEFAULT_EXCLUSIONS } from '../git/defaultExclusions';
import { filesOf, isAncestor, LOAD_ANY_NAME, publicCommitsOf } from '../git/merge';
import { isOid, type RunGit } from '../git/objects';
import { PublicRepo } from '../git/publicRepo';
import { listServer, overNetwork } from '../git/remote';
import { joinNul, runGit } from '../git/run';
import { assertServerUrl } from '../git/url';
import { Allowances } from '../security/allowances';
import { assertPublicDestination } from '../security/destination';
import type { Finding } from '../security/findings';
import { protect } from '../security/protect';
import {
  isInside,
  privateDirectory,
  readIfPresent,
  readJson,
  removeTemporaries,
  writeJson,
} from '../storage/files';
import { withLock } from '../storage/lock';
import { projectStore, type ProjectStore } from '../storage/projectStore';
import { markImpossible } from '../sync/apply';
import { NO_REDIRECTION } from '../sync/push';
import { rememberPublished } from '../sync/send';
import { exists, removeFolder, renamePatiently } from './copy';
import { NO_HELPER, prepareFreshGit } from './freshGit';
import { assertSafeNames, impossibleNames, isPossibleOnWindows } from './names';
import { branchSchema, parseProjectFile, PROJECT_FILE, type ProjectFile } from './projectFile';
import { listStores, projectRecordSchema, type ProjectRecord } from './record';
import { exposedInHistory, type PublicAccess, type SetupContext } from './setup';

/** What is known of a project once its private repository is here, before any file is written. */
export interface Recovery {
  id: string;
  branch: string;
  files: number;
  /** Written by another machine, or by anyone: a suggestion, for the user to confirm. */
  suggested: ProjectFile | undefined;
  invalidProjectFile: boolean;
  /** Files this system cannot hold. They stay on the server. */
  impossible: string[];
}

export interface RecoveryChoices {
  name: string;
  /** Where the folder of the project is created. */
  parent: string;
  folder: string;
  /** null: no public side on this machine. */
  publicUrl: string | null;
  privateAccount?: string | undefined;
  publicAccount?: string | undefined;
  privateConfirmed?: boolean;
  /** The user read that the public repository does not match what was recovered. */
  confirmDiverged?: boolean;
  /** For a project that does not say which ones it wants. */
  exclusions?: readonly string[];
  language: Language;
}

const recoverySchema = z.strictObject({
  version: z.literal(1),
  privateUrl: z.string(),
  allowInsecure: z.boolean(),
  branch: branchSchema,
  /** The folder being prepared, next to its final place. */
  temporary: z.string().nullable(),
  /** Set when everything is ready: only the final move remains. */
  record: projectRecordSchema.nullable(),
  published: z.string().refine(isOid).nullable(),
});

type State = z.infer<typeof recoverySchema>;

const gitOf =
  (gitDir: string): RunGit =>
  (args, options = {}) =>
    runGit([`--git-dir=${gitDir}`, ...args], { ...options, cwd: gitDir });

async function readBlob(git: RunGit, commit: string, file: string): Promise<string | undefined> {
  const args = ['cat-file', 'blob', `${commit}:${file}`];
  const { code, stdout } = await git(args, { okCodes: [128] });
  return code === 0 ? stdout.toString('utf8') : undefined;
}

/** The branch of the project: the one that holds the file DoublePush writes. */
async function findBranch(git: RunGit): Promise<string> {
  const { stdout } = await git(['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads']);
  const branches = stdout
    .toString('utf8')
    .split('\n')
    .filter((name) => branchSchema.safeParse(name).success);
  const head = (await git(['symbolic-ref', '--short', 'HEAD'], { okCodes: [1, 128] })).stdout;
  const usual = head.toString('utf8').trim();
  branches.sort((a, b) => Number(b === usual) - Number(a === usual));
  for (const branch of branches)
    if ((await readBlob(git, `refs/heads/${branch}`, PROJECT_FILE)) !== undefined) return branch;
  const [first] = branches;
  if (first === undefined)
    throw new DoublePushError('nothing-to-recover', 'The private repository is empty.');
  return first;
}

async function discard(store: ProjectStore): Promise<void> {
  const state = await readJson(store.recovery, recoverySchema);
  if (state?.temporary) await removeFolder(state.temporary);
  await removeFolder(store.completeGitDir);
  await removeFolder(store.directory);
}

const setupLock = (dataDirectory: string): string => path.join(dataDirectory, 'setup.lock');

/** First step: brings the private repository here, and reads what it says about itself. */
export async function downloadProject(
  options: {
    privateUrl: string;
    allowInsecure?: boolean;
    access?: PublicAccess | undefined;
    platform?: NodeJS.Platform;
  },
  context: SetupContext,
): Promise<Recovery> {
  const { privateUrl, access, allowInsecure = false, platform = process.platform } = options;
  const { dataDirectory, signal } = context;
  assertServerUrl(privateUrl, { allowInsecure });
  await privateDirectory(dataDirectory);
  return withLock(setupLock(dataDirectory), async () => {
    const store = projectStore(dataDirectory, randomUUID());
    const { completeGitDir } = store;
    const cwd = path.dirname(completeGitDir);
    await privateDirectory(cwd);
    await privateDirectory(store.directory);
    const state: State = {
      version: 1,
      privateUrl,
      allowInsecure,
      branch: 'main',
      temporary: null,
      record: null,
      published: null,
    };
    await writeJson(store.recovery, state);
    try {
      const credentials = access && { ...access, url: privateUrl };
      await withCredentials(credentials, access?.helper ?? NO_HELPER, async (auth) => {
        const heads = await listServer(privateUrl, { cwd, auth, signal });
        if (!heads.some(([, name]) => name.startsWith('refs/heads/')))
          throw new DoublePushError('nothing-to-recover', 'The private repository is empty.');
        const clone = ['clone', '--quiet', '--bare', '--no-hardlinks', '--template='];
        await overNetwork(
          (args, more = {}) => runGit(args, { ...more, cwd }),
          [...NO_REDIRECTION, ...clone, '--', privateUrl, completeGitDir],
          { auth, signal },
        );
      });
      const git = gitOf(completeGitDir);
      const branch = await findBranch(git);
      await git(['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
      const names = [...(await filesOf(git, 'HEAD')).keys()];
      assertSafeNames(names);
      const text = await readBlob(git, 'HEAD', PROJECT_FILE);
      const suggested = text === undefined ? undefined : parseProjectFile(text);
      await writeJson(store.recovery, { ...state, branch });
      return {
        id: store.id,
        branch,
        files: names.length,
        suggested,
        invalidProjectFile: text !== undefined && !suggested,
        impossible: impossibleNames(names, platform),
      };
    } catch (error) {
      await discard(store);
      throw error;
    }
  });
}

/** Gives up a project that was downloaded, and never placed in a folder. */
export async function abandonRecovery(dataDirectory: string, id: string): Promise<void> {
  const store = projectStore(dataDirectory, id);
  await withLock(setupLock(dataDirectory), async () => {
    if ((await readJson(store.recovery, recoverySchema)) && !(await exists(store.record)))
      await discard(store);
  });
}

/** The final folder: it must not exist yet, or be empty. */
async function destination(choices: RecoveryChoices, dataDirectory: string): Promise<string> {
  const { parent, folder } = choices;
  const isName =
    folder.trim() !== '' &&
    !/[/\\\0]/.test(folder) &&
    !['.', '..', '.git'].includes(folder.toLowerCase()) &&
    (process.platform !== 'win32' || isPossibleOnWindows(folder));
  if (!isName) throw new DoublePushError('invalid-input', 'Invalid folder name.');
  if (!(await exists(parent)) || !(await lstat(await realpath(parent))).isDirectory())
    throw new DoublePushError('folder-missing', 'The destination folder was not found.');
  const root = path.join(await realpath(parent), folder);
  const data = await realpath(dataDirectory);
  if (isInside(data, root) || isInside(root, data) || root.split(path.sep).includes('.git'))
    throw new DoublePushError('unsupported-project', 'This folder belongs to a program.');
  if (await exists(root)) {
    const isEmpty = (await lstat(root)).isDirectory() && (await readdir(root)).length === 0;
    if (!isEmpty) throw new DoublePushError('folder-not-empty', 'This folder holds files.');
  }
  return root;
}

/**
 * Second step: writes the files and rebuilds .git from the public server. Everything is prepared
 * in a folder next to the final one, which takes its name in one step.
 */
export async function placeProject(
  id: string,
  choices: RecoveryChoices,
  context: SetupContext,
  platform: NodeJS.Platform = process.platform,
): Promise<{ record: ProjectRecord; exposed: Finding[] }> {
  const { dataDirectory, signal } = context;
  const store = projectStore(dataDirectory, id);
  return withLock(setupLock(dataDirectory), async () => {
    const state = await readJson(store.recovery, recoverySchema);
    if (!state || (await exists(store.record)))
      throw new DoublePushError('invalid-input', 'Unknown recovery.');
    const { privateUrl, allowInsecure, branch } = state;
    const root = await destination(choices, dataDirectory);
    const { publicUrl } = choices;
    if (publicUrl !== null) {
      assertServerUrl(publicUrl, { allowInsecure });
      assertPublicDestination(publicUrl, privateUrl, root);
    }
    const temporary = path.join(path.dirname(root), `.doublepush-${id}`);
    await writeJson(store.recovery, { ...state, temporary });
    try {
      const repo = await prepareFreshGit({
        root: temporary,
        workspace: temporary,
        formerGit: undefined,
        url: publicUrl ?? undefined,
        branch,
        deny: context.deny,
        access: context.publicAccess,
        signal,
      });
      const complete = await CompleteRepo.adopt({
        source: repo,
        root: temporary,
        gitDir: store.completeGitDir,
        privateUrl,
        allowInsecure,
      });
      const published = (await repo.head()) ?? null;
      if (published !== null) await align(repo, complete, published, choices.confirmDiverged);
      await writeFiles(repo, complete, platform);

      const text = await readIfPresent(path.join(temporary, PROJECT_FILE));
      const file = text === undefined ? undefined : parseProjectFile(text);
      const forbidden = file?.forbidden ?? [];
      const allowances = await Allowances.load(store.allowances);
      const exposed =
        publicUrl === null
          ? []
          : await exposedInHistory({
              repo,
              deny: context.deny.with(forbidden),
              allowances,
              signal,
            });
      const record = projectRecordSchema.parse({
        version: 1,
        id,
        name: choices.name,
        root,
        addedAt: new Date().toISOString(),
        situation: 'clean',
        language: choices.language,
        privateUrl,
        accounts: {
          private: choices.privateAccount ?? null,
          public: publicUrl === null ? null : (choices.publicAccount ?? null),
        },
        privateConfirmed: choices.privateConfirmed ?? false,
        allowInsecure,
        publicRemote: publicUrl === null ? null : 'origin',
        branch,
        exclusions: [...(file?.exclusions ?? choices.exclusions ?? DEFAULT_EXCLUSIONS)],
        forbidden,
        hold: exposed.length > 0 ? 'history-exposed' : null,
        undo: {
          backup: null,
          replacedGit: true,
          gitignore: null,
          // It came with the project: removing the project leaves it there.
          projectFile: {
            before: text ?? null,
            after: createHash('sha256')
              .update(text ?? '')
              .digest('hex'),
          },
          addedRemote: null,
          settings: [],
        },
      });
      if (signal?.aborted) throw new DoublePushError('aborted', 'The operation was cancelled.');

      const ready: State = { ...state, temporary, record, published };
      await writeJson(store.recovery, ready);
      if (await exists(root)) await rmdir(root); // fails unless it is empty
      await renamePatiently(temporary, root);
      await finish(store, record, published, context);
      return { record, exposed };
    } catch (error) {
      // After the move, the next start finishes the work.
      if (await exists(temporary)) {
        await removeFolder(temporary);
        await writeJson(store.recovery, state);
      }
      throw error;
    }
  });
}

/**
 * Puts .git on the public commit the private files were made from. On the last one of the server
 * instead, a commit made elsewhere would look undone in the folder, and the next send would
 * really undo it.
 */
async function align(
  repo: PublicRepo,
  complete: CompleteRepo,
  tip: string,
  confirmDiverged = false,
): Promise<void> {
  for (const oid of await repo.presentCommits(await publicCommitsOf(complete.git, 'HEAD')))
    if (await isAncestor(repo.git, oid, tip)) {
      await repo.git([...LOAD_ANY_NAME, 'reset', '--mixed', '--quiet', oid]);
      return;
    }
  if (!confirmDiverged)
    throw new DoublePushError(
      'public-diverged',
      'The public repository has nothing in common with the recovered files.',
    );
}

async function writeFiles(
  repo: PublicRepo,
  complete: CompleteRepo,
  platform: NodeJS.Platform,
): Promise<void> {
  const names = [...(await filesOf(complete.git, 'HEAD')).keys()];
  const published = new Set(await repo.trackedPaths());
  const impossible = new Set(impossibleNames(names, platform));
  await complete.keepBytesOf(names.filter((file) => !published.has(file)));
  await complete.git([...LOAD_ANY_NAME, 'read-tree', 'HEAD']);
  const possible = names.filter((file) => !impossible.has(file));
  if (possible.length > 0)
    await complete.git(['checkout-index', '-z', '--stdin'], { input: joinNul(possible) });
  await markImpossible(complete.git, [...impossible]);
  await markImpossible(
    repo.git,
    [...impossible].filter((file) => published.has(file)),
  );
  for (const git of [complete.git, repo.git])
    await git(['update-index', '-q', '--refresh'], { okCodes: [1] });
}

/** The folder is in its place: protections, then the project is added. Can be repeated. */
async function finish(
  store: ProjectStore,
  record: ProjectRecord,
  published: string | null,
  context: SetupContext,
): Promise<void> {
  const { root, privateUrl } = record;
  const repo = await PublicRepo.open(root);
  await protect({
    repo,
    store,
    deny: context.deny.with(record.forbidden),
    runner: context.runner,
    language: record.language,
    complete: { gitDir: store.completeGitDir, url: privateUrl },
    hold: record.hold,
  });
  const gitDir = store.completeGitDir;
  const complete = await CompleteRepo.open({ source: repo, gitDir, privateUrl });
  await complete.git(['config', 'core.worktree', root]);
  // What the server has: everything that was just downloaded.
  await complete.git(['update-ref', `refs/remotes/${REMOTE}/${record.branch}`, 'HEAD']);
  if (published !== null) await rememberPublished({ store }, published);
  await writeJson(store.record, record);
  await rm(store.recovery, { force: true });
}

/** To be called at startup. Finishes what was in its place, and drops what was not. */
export async function resumeRecoveries(context: SetupContext): Promise<void> {
  const { dataDirectory } = context;
  for (const store of await listStores(dataDirectory))
    await withLock(setupLock(dataDirectory), async () => {
      const state = await readJson(store.recovery, recoverySchema);
      if (!state) {
        // Stopped before its first file was written: an empty folder.
        await removeTemporaries(store.directory);
        await rmdir(store.directory).catch(() => undefined);
        return;
      }
      if (await exists(store.record)) {
        await rm(store.recovery, { force: true });
        return;
      }
      const { record, temporary, published } = state;
      const isPlaced =
        record !== null &&
        temporary !== null &&
        !(await exists(temporary)) &&
        (await exists(path.join(record.root, '.git')));
      if (isPlaced) await finish(store, record, published, context);
      else await discard(store);
    });
}
