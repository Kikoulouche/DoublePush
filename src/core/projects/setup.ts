import type { Language } from '../../i18n/languages';
import { createHash, randomUUID } from 'node:crypto';
import { readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { CompleteRepo } from '../git/completeRepo';
import { DEFAULT_EXCLUSIONS } from '../git/defaultExclusions';
import { PublicRepo } from '../git/publicRepo';
import { runGit, splitNul } from '../git/run';
import {
  assertServerUrl,
  isShareableUrl,
  repositoryIdentity,
  withoutCredentials,
} from '../git/url';
import type { DenyList } from '../security/denylist';
import { assertPublicDestination } from '../security/destination';
import type { Finding } from '../security/findings';
import { PublicGuard } from '../security/guard';
import type { HookRunner } from '../security/hookScript';
import { protect, unprotect } from '../security/protect';
import {
  privateDirectory,
  readIfPresent,
  readJson,
  writeAtomic,
  writeJson,
} from '../storage/files';
import { withLock } from '../storage/lock';
import { projectStore, type ProjectStore } from '../storage/projectStore';
import { repositoryState, type Analysis } from './analyze';
import {
  assertFreeSpace,
  copyVerified,
  exists,
  removeFolder,
  renamePatiently,
  stamp,
} from './copy';
import { prepareFreshGit } from './freshGit';
import { PROJECT_FILE, projectFileSchema, type ProjectFile } from './projectFile';
import {
  journalSchema,
  listProjects,
  listStores,
  projectRecordSchema,
  type Journal,
  type ProjectRecord,
} from './record';

export interface SetupChoices {
  name: string;
  privateUrl: string;
  /** An address for a public repository that .git does not know. undefined: the analysed remote. */
  publicUrl?: string | undefined;
  /** Leaves the public side out, even if there is one. */
  privateOnly?: boolean;
  exclusions?: readonly string[];
  /** Written only if the project has no .gitignore. */
  gitignore?: string | undefined;
  /** The user read that the public repository has commits this folder does not descend from. */
  confirmDiverged?: boolean;
  /** The user agreed to a local folder or to plain HTTP. */
  allowInsecure?: boolean;
  /** Identifiers of the accounts to use on each side. */
  privateAccount?: string | undefined;
  publicAccount?: string | undefined;
  /** For a server whose visibility cannot be asked: the user states that it is private. */
  privateConfirmed?: boolean;
  language: Language;
}

export type Step =
  | 'backup-git'
  | 'copy-git-to-private'
  | 'clone-git-to-private'
  | 'create-private'
  | 'rebuild-git-from-public'
  | 'create-git'
  | 'connect-public'
  | 'allow-public-push'
  | 'remove-private-remote'
  | 'write-gitignore'
  | 'write-project-file'
  | 'install-protections';

export type Notice =
  | 'unpublished-commits-become-changes'
  | 'other-branches-stay-private'
  | 'stash-stays-private'
  | 'change-exposed-keys';

export interface Plan {
  steps: Step[];
  notices: Notice[];
}

interface Decision {
  /** Address of the public side, or undefined when there is none. */
  url: string | undefined;
  /** .git is prepared anew instead of being kept. */
  replaceGit: boolean;
  /** A remote of the kept .git that leads to the private server. */
  privateRemotes: string[];
}

function decide(analysis: Analysis, choices: SetupChoices): Decision {
  const { publicRemote, situation, root } = analysis;
  const url = choices.privateOnly ? undefined : (choices.publicUrl ?? publicRemote?.url);
  const replaceGit = situation === 'empty' || (situation === 'mixed' && url !== undefined);
  const home = repositoryIdentity(choices.privateUrl, root);
  const privateRemotes = replaceGit
    ? []
    : analysis.remotes
        .filter((remote) =>
          [remote.url, remote.pushUrl].some((item) => repositoryIdentity(item, root) === home),
        )
        .map((remote) => remote.name);
  return { url, replaceGit, privateRemotes };
}

/** What adding the project will do. To be shown, and accepted, before anything happens. */
export function describeSetup(analysis: Analysis, choices: SetupChoices): Plan {
  const { situation, hasGitFolder, publicRemote } = analysis;
  const { url, replaceGit, privateRemotes } = decide(analysis, choices);
  const steps: Step[] = [];
  const notices: Notice[] = [];

  if (replaceGit && hasGitFolder) steps.push('backup-git');
  if (situation === 'empty') steps.push('create-private');
  else steps.push(situation === 'mixed' ? 'copy-git-to-private' : 'clone-git-to-private');
  if (replaceGit) steps.push(url === undefined ? 'create-git' : 'rebuild-git-from-public');
  else {
    if (choices.publicUrl !== undefined && url !== undefined) steps.push('connect-public');
    else if (url !== undefined && publicRemote && publicRemote.pushUrl !== publicRemote.url)
      steps.push('allow-public-push');
    if (privateRemotes.length > 0) steps.push('remove-private-remote');
  }
  if (analysis.gitignore && choices.gitignore !== undefined) steps.push('write-gitignore');
  steps.push('write-project-file', 'install-protections');

  if (replaceGit && situation === 'mixed') {
    if (analysis.unpublishedCommits > 0) notices.push('unpublished-commits-become-changes');
    if (analysis.otherBranches.length > 0) notices.push('other-branches-stay-private');
    if (analysis.warnings.includes('stash')) notices.push('stash-stays-private');
  }
  if (url !== undefined && analysis.exposedFindings.length > 0) notices.push('change-exposed-keys');
  return { steps, notices };
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const workspaceOf = (root: string, id: string): string =>
  path.join(root, '.doublepush', `setup-${id}`);

export interface SetupResult {
  record: ProjectRecord;
  /** Secrets already online. The public side stays closed until the user deals with them. */
  exposed: Finding[];
}

export interface SetupContext {
  dataDirectory: string;
  deny: DenyList;
  runner: HookRunner;
  signal?: AbortSignal | undefined;
  /** Access to the public server, when it needs an account. */
  publicAccess?: PublicAccess | undefined;
}

export interface PublicAccess {
  username: string;
  token: string;
  helper: HookRunner;
  authorityFile?: string | undefined;
}

/**
 * Adds an analysed project. Everything is prepared aside first; the folder itself is only touched
 * at the end. Any failure, or a crash followed by `recoverSetups`, brings it back as it was.
 */
export async function addProject(
  analysis: Analysis,
  choices: SetupChoices,
  context: SetupContext,
): Promise<SetupResult> {
  const { dataDirectory } = context;
  if (analysis.obstacles.length > 0)
    throw new DoublePushError('unsupported-project', analysis.obstacles.join(', '));
  await privateDirectory(dataDirectory);
  // One setup at a time: two of them could be about the same folder.
  return withLock(path.join(dataDirectory, 'setup.lock'), async () => {
    if ((await listProjects(dataDirectory)).some((project) => project.root === analysis.root))
      throw new DoublePushError('already-added', 'This project is already in DoublePush.');
    if ((await repositoryState(analysis.root)) !== analysis.state)
      throw new DoublePushError('project-changed', 'The project changed since it was analysed.');
    const store = projectStore(dataDirectory, randomUUID());
    try {
      return await new Setup(analysis, choices, context, store).run();
    } catch (error) {
      await undoInterrupted(store, false);
      throw error;
    }
  });
}

class Setup {
  private readonly root: string;
  private readonly git: string;
  private readonly workspace: string;
  private readonly decision: Decision;
  private readonly analysis: Analysis;
  private readonly choices: SetupChoices;
  private readonly context: SetupContext;
  private readonly store: ProjectStore;

  constructor(
    analysis: Analysis,
    choices: SetupChoices,
    context: SetupContext,
    store: ProjectStore,
  ) {
    this.analysis = analysis;
    this.choices = choices;
    // What the file of the project adds to the list applies from now on.
    const deny = context.deny.with(analysis.suggested?.forbidden ?? []);
    this.context = { ...context, deny };
    this.store = store;
    this.root = analysis.root;
    this.git = path.join(analysis.root, '.git');
    this.workspace = workspaceOf(analysis.root, store.id);
    this.decision = decide(analysis, choices);
  }

  async run(): Promise<SetupResult> {
    const { analysis, choices, store, decision, root } = this;
    const { signal } = this.context;
    const url = await this.publicUrl();
    const file = this.projectFile(url);
    const insecure = choices.allowInsecure ? { allowInsecure: true } : {};
    assertServerUrl(choices.privateUrl, insecure);
    if (url !== undefined) {
      assertServerUrl(url, insecure);
      assertPublicDestination(url, choices.privateUrl, root);
    }

    const backup =
      decision.replaceGit && analysis.hasGitFolder
        ? path.join(store.backups, `${stamp()}-original.git`)
        : null;
    const gitignore =
      analysis.gitignore && choices.gitignore !== undefined ? choices.gitignore : undefined;
    const projectFileText = JSON.stringify(file, null, 2) + '\n';
    const record: ProjectRecord = projectRecordSchema.parse({
      version: 1,
      id: store.id,
      name: choices.name,
      root,
      addedAt: new Date().toISOString(),
      situation: analysis.situation,
      language: choices.language,
      privateUrl: choices.privateUrl,
      accounts: { private: choices.privateAccount ?? null, public: choices.publicAccount ?? null },
      privateConfirmed: choices.privateConfirmed ?? false,
      allowInsecure: choices.allowInsecure ?? false,
      publicRemote: url === undefined ? null : this.remoteName(),
      branch: analysis.branch,
      exclusions: file.exclusions,
      forbidden: file.forbidden,
      hold: null,
      undo: {
        backup,
        replacedGit: decision.replaceGit,
        gitignore: gitignore === undefined ? null : sha256(gitignore),
        projectFile: {
          before: (await readIfPresent(path.join(root, PROJECT_FILE))) ?? null,
          after: sha256(projectFileText),
        },
        addedRemote:
          !decision.replaceGit && choices.publicUrl !== undefined && url !== undefined
            ? this.remoteName()
            : null,
        settings: await this.settingsToRemove(),
      },
    });

    // --- Preparation: the folder is only read, apart from .doublepush/setup-…
    await privateDirectory(store.directory);
    await this.journal('preparing', record);
    if (analysis.hasGitFolder) await assertFreeSpace(this.context.dataDirectory, this.git, 2);
    await analysis.allowances.saveTo(store.allowances);

    let source: PublicRepo;
    if (decision.replaceGit) {
      if (backup !== null) await copyVerified(this.git, backup);
      source = await this.freshGit(url);
      await this.assertDescends(source);
    } else source = await PublicRepo.open(root);

    const target = {
      source,
      root,
      gitDir: store.completeGitDir,
      privateUrl: choices.privateUrl,
      allowInsecure: choices.allowInsecure,
    };
    if (analysis.situation === 'empty')
      await CompleteRepo.create({ ...target, branch: analysis.branch });
    else if (analysis.situation === 'clean') await CompleteRepo.cloneFrom({ ...target, signal });
    else {
      await copyVerified(this.git, store.completeGitDir);
      await CompleteRepo.adopt(target);
    }

    const exposed = url === undefined ? [] : await this.exposedIn(source);
    if (exposed.length > 0) record.hold = 'history-exposed';

    // --- Change: short, and every step can be undone from the journal.
    if (signal?.aborted) throw new DoublePushError('aborted', 'The operation was cancelled.');
    if ((await repositoryState(root)) !== analysis.state)
      throw new DoublePushError('project-changed', 'The project changed during the preparation.');
    await this.journal('applying', record);
    if (decision.replaceGit) {
      if (analysis.hasGitFolder)
        await renamePatiently(this.git, path.join(this.workspace, 'old.git'));
      await renamePatiently(path.join(this.workspace, 'new', '.git'), this.git);
    }
    const repo = await PublicRepo.open(root);
    if (record.undo.addedRemote !== null && url !== undefined)
      await repo.git(['remote', 'add', '--', record.undo.addedRemote, url]);
    for (const name of new Set(record.undo.settings.map(([item]) => item)))
      await repo.git(['config', '--local', '--unset-all', name], { okCodes: [5] });
    await privateDirectory(this.workspace);
    if (gitignore !== undefined)
      await writeAtomic(path.join(root, '.gitignore'), gitignore, 0o644, this.workspace);
    await writeAtomic(path.join(root, PROJECT_FILE), projectFileText, 0o600, this.workspace);
    await protect({
      repo,
      store,
      deny: this.context.deny,
      runner: this.context.runner,
      language: choices.language,
      complete: { gitDir: store.completeGitDir, url: choices.privateUrl },
      hold: record.hold,
    });

    // From here on, the project is added.
    await writeJson(store.record, record);
    await cleanWorkspace(root, store.id);
    await rm(store.journal, { force: true });
    return { record, exposed };
  }

  /** The public half of a setup, for a project whose private half exists. */
  async connect(former: ProjectRecord, account: string | null): Promise<SetupResult> {
    const { root, git, decision, store, analysis, choices } = this;
    const url = choices.publicUrl ?? '';
    assertServerUrl(url, former.allowInsecure ? { allowInsecure: true } : {});
    assertPublicDestination(url, former.privateUrl, root);
    const known = analysis.remotes.find((remote) => remote.url === url && remote.pushUrl === url);
    const remote = decision.replaceGit ? 'origin' : (known?.name ?? this.remoteName());

    let source = await PublicRepo.open(root);
    const undo = { ...former.undo };
    if (decision.replaceGit) {
      await assertFreeSpace(this.context.dataDirectory, git, 1);
      const backup = path.join(store.backups, `${stamp()}-original.git`);
      await copyVerified(git, backup);
      source = await this.freshGit(url);
      await this.assertDescends(source);
      // Before the exchange: undoing then gives the same .git back, whatever happens next.
      if (!undo.replacedGit) Object.assign(undo, { replacedGit: true, backup });
    } else if (!known) undo.addedRemote = remote;
    const exposed = await this.exposedIn(source);
    const next: ProjectRecord = {
      ...former,
      undo,
      publicRemote: remote,
      accounts: { ...former.accounts, public: account },
      hold: exposed.length > 0 ? 'history-exposed' : null,
    };
    if ((await repositoryState(root)) !== analysis.state)
      throw new DoublePushError('project-changed', 'The project changed during the preparation.');
    await writeJson(store.record, { ...former, undo });
    if (decision.replaceGit) {
      await renamePatiently(git, path.join(this.workspace, 'old.git'));
      await renamePatiently(path.join(this.workspace, 'new', '.git'), git);
    } else if (!known) await source.git(['remote', 'add', '--', remote, url]);
    await protect({
      repo: await PublicRepo.open(root),
      store,
      deny: this.context.deny,
      runner: this.context.runner,
      language: former.language,
      complete: { gitDir: store.completeGitDir, url: former.privateUrl },
      hold: next.hold,
    });
    await writeJson(store.record, next);
    return { record: next, exposed };
  }

  private freshGit(url: string | undefined): Promise<PublicRepo> {
    return prepareFreshGit({
      root: this.root,
      workspace: path.join(this.workspace, 'new'),
      formerGit: this.analysis.hasGitFolder ? this.git : undefined,
      url,
      branch: this.analysis.branch,
      deny: this.context.deny,
      access: this.context.publicAccess,
      signal: this.context.signal,
    });
  }

  private journal(phase: Journal['phase'], record: ProjectRecord): Promise<void> {
    return writeJson(this.store.journal, { version: 1, phase, record } satisfies Journal);
  }

  private remoteName(): string {
    const { analysis, choices, decision } = this;
    if (decision.replaceGit) return 'origin';
    if (choices.publicUrl === undefined) return analysis.publicRemote?.name ?? 'origin';
    const taken = new Set(analysis.remotes.map((remote) => remote.name));
    return ['origin', 'public', 'doublepush-public'].find((name) => !taken.has(name)) ?? 'origin';
  }

  private async publicUrl(): Promise<string | undefined> {
    const { analysis, choices } = this;
    if (choices.privateOnly) return undefined;
    if (choices.publicUrl !== undefined) return choices.publicUrl;
    if (!analysis.publicRemote) return undefined;
    // The analysis only holds a masked address.
    const args = ['config', '--local', '--get', `remote.${analysis.publicRemote.name}.url`];
    const { stdout } = await runGit(args, { cwd: this.root });
    return withoutCredentials(stdout.toString('utf8').replace(/\r?\n$/, ''));
  }

  private projectFile(url: string | undefined): ProjectFile {
    const { analysis, choices } = this;
    const file = {
      version: 1,
      name: choices.name,
      // An address only this machine understands is of no use to the others.
      publicUrl: url !== undefined && isShareableUrl(url) ? url : null,
      branch: analysis.branch,
      exclusions: [...(choices.exclusions ?? DEFAULT_EXCLUSIONS)],
      forbidden: analysis.suggested?.forbidden ?? [],
    };
    const parsed = projectFileSchema.safeParse(file);
    if (!parsed.success)
      throw new DoublePushError('invalid-input', 'Invalid name, branch or exclusions.');
    return parsed.data;
  }

  /** A blocked push address, and the remotes that lead to the private server. */
  private async settingsToRemove(): Promise<[string, string][]> {
    const { analysis, choices, decision } = this;
    if (decision.replaceGit) return [];
    const { stdout } = await runGit(['config', '--local', '--list', '-z'], { cwd: this.root });
    const entries = splitNul(stdout).map((entry): [string, string] => {
      const at = entry.indexOf('\n');
      return at === -1 ? [entry, 'true'] : [entry.slice(0, at), entry.slice(at + 1)];
    });
    const branches = new Set(
      entries
        .filter(
          ([name, value]) =>
            /^branch\..*\.remote$/.test(name) && decision.privateRemotes.includes(value),
        )
        .map(([name]) => name.slice(0, -'remote'.length)),
    );
    const used = decision.url !== undefined && choices.publicUrl === undefined;
    return entries.filter(
      ([name]) =>
        (used && name === `remote.${analysis.publicRemote?.name ?? ''}.pushurl`) ||
        decision.privateRemotes.some((remote) => name.startsWith(`remote.${remote}.`)) ||
        [...branches].some((prefix) => [`${prefix}remote`, `${prefix}merge`].includes(name)),
    );
  }

  /**
   * The next public commit will record the folder as it is. If the public side has commits this
   * folder does not contain, it would undo them: the user must know.
   */
  private async assertDescends(fresh: PublicRepo): Promise<void> {
    const tip = await fresh.head();
    if (tip === undefined || this.choices.confirmDiverged) return;
    if (this.analysis.situation === 'mixed') {
      const args = ['--no-optional-locks', 'merge-base', '--is-ancestor', tip, 'HEAD'];
      const { code } = await runGit(args, { cwd: this.root, okCodes: [1, 128] });
      if (code === 0) return;
    }
    throw new DoublePushError(
      'public-diverged',
      'The public repository has commits that this folder does not descend from.',
    );
  }

  /** Reads the public history again, from what will really be used. */
  private async exposedIn(source: PublicRepo): Promise<Finding[]> {
    if (!this.decision.replaceGit) return this.analysis.exposedFindings;
    return exposedInHistory({
      repo: source,
      deny: this.context.deny,
      allowances: this.analysis.allowances,
      envRoot: this.root,
      signal: this.context.signal,
    });
  }
}

/** Private content anywhere in the history of a repository that comes from the public server. */
export async function exposedInHistory(
  options: Parameters<typeof PublicGuard.create>[0],
): Promise<Finding[]> {
  const guard = await PublicGuard.create(options);
  const { stdout } = await options.repo.git(['for-each-ref', '--format=%(objectname)']);
  const tips = stdout.toString('utf8').split('\n');
  const refs = tips.filter((oid) => oid !== '').map((oid) => ({ oid, name: 'history' }));
  return (await guard.checkOutgoing(refs, [])).blocking.filter(
    (finding) => finding.barrier !== 'tracked-but-ignored',
  );
}

async function cleanWorkspace(root: string, id: string): Promise<void> {
  await removeFolder(workspaceOf(root, id));
  const parent = path.join(root, '.doublepush');
  if ((await readdir(parent).catch(() => ['?'])).length === 0) await rmdir(parent);
}

/** Puts back the files and settings of the folder. Can be repeated. */
async function undoFiles(record: ProjectRecord): Promise<void> {
  const { root, undo } = record;
  const ignore = path.join(root, '.gitignore');
  const text = await readIfPresent(ignore);
  if (undo.gitignore !== null && text !== undefined && sha256(text) === undo.gitignore)
    await rm(ignore);

  // Modified since: it is not ours any more.
  const file = path.join(root, PROJECT_FILE);
  const current = await readIfPresent(file);
  if (current !== undefined && sha256(current) === undo.projectFile.after) {
    if (undo.projectFile.before === null) await rm(file);
    else {
      const workspace = workspaceOf(root, record.id);
      await privateDirectory(workspace);
      await writeAtomic(file, undo.projectFile.before, 0o644, workspace);
    }
  }
}

async function undoSettings(record: ProjectRecord): Promise<void> {
  const repo = await PublicRepo.open(record.root);
  await unprotect(repo);
  const { addedRemote, settings } = record.undo;
  if (addedRemote !== null)
    await repo.git(['remote', 'remove', '--', addedRemote], { okCodes: [1, 2, 128] });
  const present = new Set(
    splitNul((await repo.git(['config', '--local', '--list', '--name-only', '-z'])).stdout),
  );
  for (const [name, value] of settings)
    if (!present.has(name)) await repo.git(['config', '--local', '--add', name, value]);
}

/** Keeps a folder that is about to be replaced, in case it holds something recent. */
async function keepAside(store: ProjectStore, folder: string, label: string): Promise<string> {
  const target = path.join(store.backups, `${stamp()}-${label}.git`);
  await copyVerified(folder, target);
  return target;
}

/** Ends a setup that did not go to its end: the folder comes back as it was. */
async function undoInterrupted(store: ProjectStore, afterCrash: boolean): Promise<void> {
  const journal = await readJson(store.journal, journalSchema);
  if (!journal) return;
  const { record, phase } = journal;
  const git = path.join(record.root, '.git');
  const workspace = workspaceOf(record.root, record.id);
  const old = path.join(workspace, 'old.git');

  if (phase === 'applying') {
    // While the new .git is still in the workspace, the one in the folder is not ours.
    const swapped =
      record.undo.replacedGit &&
      (await exists(git)) &&
      !(await exists(path.join(workspace, 'new', '.git')));
    if (swapped) {
      if (afterCrash) await keepAside(store, git, 'interrupted');
      await renamePatiently(git, path.join(workspace, 'discarded.git'));
    }
    if ((await exists(old)) && !(await exists(git))) await renamePatiently(old, git);
    if (!record.undo.replacedGit) await undoSettings(record);
    await undoFiles(record);
    if (await exists(old))
      throw new DoublePushError('folder-busy', 'The original .git could not be put back.');
  }
  await cleanWorkspace(record.root, record.id);
  await removeFolder(store.completeGitDir);
  // The original is back in place, so its copy is of no more use.
  if (record.undo.backup !== null) await removeFolder(record.undo.backup);
  await rmdir(store.backups).catch(() => undefined);
  await removeFolder(store.directory);
}

/** To be called at startup, before anything else. Returns the folders that were put back. */
export async function recoverSetups(dataDirectory: string): Promise<string[]> {
  if ((await listStores(dataDirectory)).length === 0) return [];
  return withLock(path.join(dataDirectory, 'setup.lock'), async () => {
    const restored: string[] = [];
    for (const store of await listStores(dataDirectory)) {
      const record = await readJson(store.record, projectRecordSchema);
      if (record) {
        // Added, or being changed: finish cleaning.
        if (await exists(record.root)) await cleanAfterSwap(record.root, record.id);
        await rm(store.journal, { force: true });
        continue;
      }
      const journal = await readJson(store.journal, journalSchema);
      if (!journal || !(await exists(journal.record.root))) continue; // a disk not plugged in
      await undoInterrupted(store, true);
      restored.push(journal.record.root);
    }
    return restored;
  });
}

export interface RemovalResult {
  /** Verified copies of what left its place. */
  kept: string[];
}

/**
 * Takes a project out of DoublePush. The files of the project are not touched. With
 * `restoreGit`, .git becomes again what it was before the project was added.
 */
export async function removeProject(
  dataDirectory: string,
  id: string,
  options: { restoreGit: boolean },
): Promise<RemovalResult> {
  const store = projectStore(dataDirectory, id);
  return withLock(path.join(dataDirectory, 'setup.lock'), () =>
    withLock(store.lock, async () => {
      const record = await readJson(store.record, projectRecordSchema);
      if (!record) throw new DoublePushError('invalid-input', 'Unknown project.');
      const kept: string[] = [];
      const git = path.join(record.root, '.git');
      const workspace = workspaceOf(record.root, id);

      if (await exists(record.root)) {
        await cleanWorkspace(record.root, id);
        if (options.restoreGit && record.undo.replacedGit) {
          const restored = path.join(workspace, 'restored.git');
          if (record.undo.backup !== null) await copyVerified(record.undo.backup, restored);
          // It may hold commits made since: they are kept.
          if (await exists(git)) {
            kept.push(await keepAside(store, git, 'public'));
            await privateDirectory(workspace);
            await renamePatiently(git, path.join(workspace, 'old.git'));
          }
          if (record.undo.backup !== null) {
            await renamePatiently(restored, git);
            // The copy may date from after the project was added.
            await undoSettings(record);
          }
        } else if (await exists(git)) {
          if (options.restoreGit) await undoSettings(record);
          else await unprotect(await PublicRepo.open(record.root));
        }
        await undoFiles(record);
      }
      if (await exists(store.completeGitDir)) {
        const target = path.join(store.backups, `${stamp()}-complete.git`);
        await privateDirectory(store.backups);
        await renamePatiently(store.completeGitDir, target);
        kept.push(target);
      }
      await rm(store.record, { force: true });
      if (await exists(record.root)) await cleanWorkspace(record.root, id);
      await removeFolder(store.directory);
      return { kept };
    }),
  );
}

/** The user changed the keys that were online, or knows they are harmless. */
export async function acknowledgeExposure(
  id: string,
  context: SetupContext,
): Promise<ProjectRecord> {
  const store = projectStore(context.dataDirectory, id);
  return withLock(store.lock, async () => {
    const record = await readJson(store.record, projectRecordSchema);
    if (!record) throw new DoublePushError('invalid-input', 'Unknown project.');
    const next: ProjectRecord = { ...record, hold: null };
    await writeJson(store.record, next);
    await protect({
      repo: await PublicRepo.open(record.root),
      store,
      deny: context.deny.with(record.forbidden),
      runner: context.runner,
      language: record.language,
      complete: { gitDir: store.completeGitDir, url: record.privateUrl },
    });
    return next;
  });
}

/**
 * Gives a public side to a project that only had a private one. If private files are in .git,
 * it is rebuilt from the public server, after a verified copy; the complete repository stays.
 * Stopped half way, the project simply remains without a public side.
 */
export async function connectPublic(
  analysis: Analysis,
  options: {
    id: string;
    url: string;
    account?: string | undefined;
    confirmDiverged?: boolean;
  },
  context: SetupContext,
): Promise<SetupResult> {
  const store = projectStore(context.dataDirectory, options.id);
  return withLock(store.lock, async () => {
    const record = await readJson(store.record, projectRecordSchema);
    if (record?.root !== analysis.root)
      throw new DoublePushError('invalid-input', 'Unknown project.');
    if (record.publicRemote !== null)
      throw new DoublePushError('already-added', 'This project already has a public side.');
    if (analysis.obstacles.length > 0)
      throw new DoublePushError('unsupported-project', analysis.obstacles.join(', '));
    if ((await repositoryState(analysis.root)) !== analysis.state)
      throw new DoublePushError('project-changed', 'The project changed since it was analysed.');
    const choices: SetupChoices = {
      name: record.name,
      privateUrl: record.privateUrl,
      publicUrl: options.url,
      confirmDiverged: options.confirmDiverged ?? false,
      allowInsecure: record.allowInsecure,
      language: record.language,
    };
    const deny = context.deny.with(record.forbidden);
    const setup = new Setup(analysis, choices, { ...context, deny }, store);
    try {
      return await setup.connect(record, options.account ?? null);
    } finally {
      await cleanAfterSwap(record.root, record.id);
    }
  });
}

/** Never leaves the folder without .git. */
async function cleanAfterSwap(root: string, id: string): Promise<void> {
  const git = path.join(root, '.git');
  const old = path.join(workspaceOf(root, id), 'old.git');
  if ((await exists(old)) && !(await exists(git))) await renamePatiently(old, git);
  await cleanWorkspace(root, id);
}
