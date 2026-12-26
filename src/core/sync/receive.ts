import path from 'node:path';
import { createHash } from 'node:crypto';
import { DoublePushError } from '../errors';
import { identityOptions, type Identities, type Identity } from '../git/completeRepo';
import {
  changeTree,
  commonAncestor,
  filesOf,
  isAncestor,
  mergeTrees,
  publicCommitsOf,
  treeOf,
  type FileConflict,
  type Version,
} from '../git/merge';
import type { RunGit } from '../git/objects';
import type { Relation } from '../git/remote';
import { exists } from '../projects/copy';
import { parseProjectFile, PROJECT_FILE } from '../projects/projectFile';
import type { Project } from '../projects/project';
import { projectRecordSchema, type ProjectRecord } from '../projects/record';
import { isEnvFile } from '../security/envValues';
import type { Finding } from '../security/findings';
import { readIfPresent, writeJson } from '../storage/files';
import { withLock } from '../storage/lock';
import { applyPlan, resumeReceive, type Applied } from './apply';
import { mergeEnv, type EnvMerge, type Pick } from './envMerge';
import { recordComplete } from './record';
import {
  contact,
  lastPublished,
  rememberPublished,
  type Servers,
  type Side,
  type SideResult,
  type SideState,
} from './send';

const MAXIMUM_TEXT = 1024 * 1024;

export interface EnvKey {
  key: string;
  mine: 'value' | 'empty' | 'absent';
  theirs: 'value' | 'empty' | 'absent';
}

/** A file both sides changed. Nothing of its content is here: it may be private. */
export interface Conflict {
  id: string;
  path: string;
  /** Not on the public side. */
  private: boolean;
  /** env: decided key by key. text: may be edited. other: one version, or the other. */
  kind: 'env' | 'text' | 'other';
  mine: 'present' | 'deleted';
  theirs: 'present' | 'deleted';
  keys: EnvKey[];
}

export type Resolution =
  | { choice: Pick }
  | { choice: 'edited'; content: string }
  | { choice: 'keys'; keys: Readonly<Record<string, Pick>> };

export type Resolutions = ReadonlyMap<string, Resolution>;

export type ReceiveNotice =
  /** The name or the exclusions chosen on another machine now apply here. */
  | 'settings-received'
  /** Part of the work is not in the public repository yet: a failed send, or another branch. */
  | 'public-work-missing'
  /** Commits were removed from the public history. They are not sent back. */
  | 'public-history-rewritten'
  /** Another machine gave the project a public side. */
  | 'public-side-elsewhere';

export interface SideNews {
  status: 'received' | 'nothing-new' | 'failed' | 'skipped';
  error?: SideResult['error'];
}

export type ReceiveResult =
  | { status: 'conflicts'; conflicts: Conflict[] }
  | ({
      status: 'done';
      private: SideNews;
      public: SideNews;
      notices: ReceiveNotice[];
      /** Secrets that came with the public history: they are online. */
      exposed: Finding[];
    } & Applied);

export interface ReceiveOptions {
  /** For the commit that keeps the local work, and the one that joins both. */
  messages: { local: string; merge: string };
  identities?: Identities | undefined;
  resolutions?: Resolutions;
  signal?: AbortSignal | undefined;
  onStep?: (step: ReceiveStep) => void;
  /** To check on one system what another one would do. */
  platform?: NodeJS.Platform;
}

export type ReceiveStep = 'contacting' | 'saving' | 'merging' | 'applying';

const isLate = (relation: Relation): boolean => relation === 'behind' || relation === 'diverged';

const NOTHING_APPLIED: Applied = { changed: 0, aside: [], asideFolder: null, impossible: [] };

// --- Conflicts --------------------------------------------------------------------------------

async function readBlob(git: RunGit, oid: string): Promise<Buffer> {
  return (await git(['cat-file', 'blob', oid])).stdout;
}

const isFile = (version: Version | null): boolean => version?.mode.startsWith('100') ?? false;

async function contentOf(git: RunGit, version: Version | null): Promise<Buffer | undefined> {
  if (!version || !isFile(version)) return undefined;
  const { stdout } = await git(['cat-file', '-s', version.oid]);
  if (Number(stdout.toString('utf8')) > MAXIMUM_TEXT) return undefined;
  const content = await readBlob(git, version.oid);
  return content.includes(0) ? undefined : content;
}

/** undefined when the file is not a .env, or cannot be compared key by key. */
async function envMergeOf(git: RunGit, conflict: FileConflict): Promise<EnvMerge | undefined> {
  if (!isEnvFile(path.posix.basename(conflict.path))) return undefined;
  const mine = await contentOf(git, conflict.mine);
  const theirs = await contentOf(git, conflict.theirs);
  if (!mine || !theirs) return undefined;
  const base = await contentOf(git, conflict.base);
  if (conflict.base && !base) return undefined;
  return mergeEnv(base, mine, theirs);
}

const stateOfKey = (value: string | undefined): EnvKey['mine'] => {
  if (value === undefined) return 'absent';
  return /^(["'`]?)\1$/.test(value.trim()) ? 'empty' : 'value';
};

async function describe(
  git: RunGit,
  conflict: FileConflict,
  published: ReadonlySet<string>,
): Promise<Conflict> {
  const { id, path: file, mine, theirs } = conflict;
  const env = await envMergeOf(git, conflict);
  const isText =
    (await contentOf(git, mine)) !== undefined && (await contentOf(git, theirs)) !== undefined;
  return {
    id,
    path: file,
    private: !published.has(file),
    kind: env ? 'env' : isText ? 'text' : 'other',
    mine: mine ? 'present' : 'deleted',
    theirs: theirs ? 'present' : 'deleted',
    keys: (env?.conflicts ?? []).map((key) => ({
      key,
      mine: stateOfKey(env?.valueOf('mine', key)),
      theirs: stateOfKey(env?.valueOf('theirs', key)),
    })),
  };
}

const MARKERS = /^(<{7}|>{7}) /m;

/** Writes a decided content: public files as Git records text, private ones as they are. */
async function save(
  git: RunGit,
  content: Buffer,
  mode: string,
  publicPath?: string,
): Promise<Version> {
  const rule = publicPath === undefined ? '--no-filters' : `--path=${publicPath}`;
  const { stdout } = await git(['hash-object', '-w', '--stdin', rule], { input: content });
  return { mode, oid: stdout.toString('utf8').trim() };
}

/** What a conflict becomes. undefined: the user has to decide. null: the file goes away. */
async function settle(
  git: RunGit,
  conflict: FileConflict,
  resolution: Resolution | undefined,
  published: ReadonlySet<string>,
): Promise<Version | null | undefined> {
  const { mine, theirs, path: file } = conflict;
  const env = await envMergeOf(git, conflict);
  const mode = mine?.mode ?? theirs?.mode ?? '100644';
  const keys = resolution?.choice === 'keys' ? resolution.keys : {};
  // Each side changed its own keys: there is nothing to ask.
  if (env && resolution?.choice !== 'mine' && resolution?.choice !== 'theirs')
    if (env.conflicts.every((key) => Object.hasOwn(keys, key)))
      return save(git, env.build(keys), mode);
  switch (resolution?.choice) {
    case 'mine':
      return mine;
    case 'theirs':
      return theirs;
    case 'edited':
      if (MARKERS.test(resolution.content))
        throw new DoublePushError('conflict-unresolved', 'Conflict markers remain.');
      return save(
        git,
        Buffer.from(resolution.content),
        mode,
        published.has(file) ? file : undefined,
      );
    default:
      // Deleted on both sides under this name: a file renamed in two ways.
      return !mine && !theirs ? null : undefined;
  }
}

/** Both versions of a file in conflict, for the user to compare. */
export async function readVersions(
  project: Project,
  conflict: FileConflict,
): Promise<{ mine: string | null; theirs: string | null }> {
  const { git } = project.complete;
  const read = async (version: Version | null): Promise<string | null> =>
    (await contentOf(git, version))?.toString('utf8') ?? null;
  return { mine: await read(conflict.mine), theirs: await read(conflict.theirs) };
}

export async function readEnvValues(
  project: Project,
  conflict: FileConflict,
  key: string,
): Promise<{ mine: string | null; theirs: string | null }> {
  const env = await envMergeOf(project.complete.git, conflict);
  if (!env?.conflicts.includes(key))
    throw new DoublePushError('project-changed', 'This key is not in conflict.');
  return { mine: env.valueOf('mine', key) ?? null, theirs: env.valueOf('theirs', key) ?? null };
}

/** Both versions in one text, between marks, for an editor. */
export async function readMarked(
  project: Project,
  conflict: FileConflict,
  labels: { mine: string; theirs: string },
): Promise<string> {
  const { git } = project.complete;
  const marked = (await contentOf(git, conflict.marked))?.toString('utf8');
  if (marked !== undefined && MARKERS.test(marked))
    return marked
      .replace(/^<{7} .*$/gm, `<<<<<<< ${labels.mine}`)
      .replace(/^>{7} .*$/gm, `>>>>>>> ${labels.theirs}`);
  const { mine, theirs } = await readVersions(project, conflict);
  if (mine === null || theirs === null)
    throw new DoublePushError('invalid-input', 'This file cannot be edited as text.');
  const end = (text: string): string => (text === '' || text.endsWith('\n') ? text : `${text}\n`);
  return `<<<<<<< ${labels.mine}\n${end(mine)}=======\n${end(theirs)}>>>>>>> ${labels.theirs}\n`;
}

// --- Commits ----------------------------------------------------------------------------------

async function commitTree(
  git: RunGit,
  options: {
    tree: string;
    parents: readonly string[];
    message: string;
    identity: Identity | undefined;
    publicCommit?: string | undefined;
  },
): Promise<string> {
  const { tree, parents, message, identity, publicCommit } = options;
  const trailer = publicCommit === undefined ? '' : `\nCommit-Public: ${publicCommit}\n`;
  const args = [
    ...identityOptions(identity),
    'commit-tree',
    tree,
    ...parents.flatMap((parent) => ['-p', parent]),
  ];
  const { stdout } = await git(args, { input: `${message}\n${trailer}` });
  return stdout.toString('utf8').trim();
}

/** Makes public commits known to the complete repository. The other way round never happens. */
async function bringPublicCommits(project: Project, commit: string): Promise<void> {
  const { complete, repo } = project;
  const from = await repo.commonDirectory();
  await complete.git([
    '-c',
    'protocol.file.allow=always',
    '-c',
    'protocol.version=2',
    'fetch',
    '--quiet',
    '--no-tags',
    '--no-write-fetch-head',
    '--no-recurse-submodules',
    '--no-auto-gc',
    '--',
    from,
    commit,
  ]);
}

// --- Reception --------------------------------------------------------------------------------

class Reception {
  private readonly project: Project;
  private readonly options: ReceiveOptions;
  private readonly notices = new Set<ReceiveNotice>();
  private readonly scratch: string;

  constructor(project: Project, options: ReceiveOptions) {
    this.project = project;
    this.options = options;
    this.scratch = path.join(project.store.directory, 'merge.index');
  }

  private assertActive(): void {
    if (this.options.signal?.aborted)
      throw new DoublePushError('aborted', 'The operation was cancelled.');
  }

  async run(servers: Servers): Promise<{ result: ReceiveResult; pending: FileConflict[] }> {
    const { project, options } = this;
    const { repo, complete, record } = project;
    const { messages, identities, signal, onStep } = options;
    const identity = identities?.private;
    await resumeReceive(project, options.platform);
    await repo.assertReady();

    onStep?.('contacting');
    const states = await contact(project, servers, ['private', 'public'], signal);
    this.assertActive();
    const news: Record<Side, SideNews> = {
      private: newsOf(states.private),
      public: newsOf(states.public),
    };
    const serverTip = lateTip(states.private);
    const publicTip = lateTip(states.public);
    if (serverTip === undefined && publicTip === undefined)
      return done({ news, notices: [], exposed: [], applied: NOTHING_APPLIED });

    // The local work first: from here on, it is in a commit and cannot be lost.
    onStep?.('saving');
    const { exclusions } = record;
    await recordComplete({ complete, source: repo, exclusions, message: messages.local, identity });
    this.assertActive();
    const from = (await complete.head()) ?? null;

    onStep?.('merging');
    const publicFrom = (await repo.head()) ?? null;
    const published = await this.publishedPaths(publicFrom, publicTip);
    const parents: string[] = [];
    let current = from;
    if (serverTip !== undefined) {
      const joined = await this.joinPrivate(from, serverTip, published);
      if ('conflicts' in joined) return this.ask(joined.conflicts, published);
      current = joined.commit;
      parents.push(...joined.parents);
    }

    let publicTo: string | null = null;
    if (publicTip !== undefined) {
      const joined = await this.joinPublic(current, publicTip, publicFrom, serverTip, published);
      if ('conflicts' in joined) return this.ask(joined.conflicts, published);
      publicTo = await this.nextPublicHead(publicFrom, publicTip);
      const unchanged = current !== null && joined.tree === (await treeOf(complete.git, current));
      if (!unchanged)
        current = await commitTree(complete.git, {
          tree: joined.tree,
          parents: parents.length > 0 ? parents : from === null ? [] : [from],
          message: messages.merge,
          identity,
          publicCommit: publicTo,
        });
    }
    if (current === null) return done({ news, notices: [], exposed: [], applied: NOTHING_APPLIED });
    this.assertActive();

    onStep?.('applying');
    const plan = {
      from,
      to: current,
      publicFrom,
      publicTo,
      exclusions: [...new Set([...exclusions, ...(await this.receivedExclusions(serverTip))])],
    };
    const applied = await applyPlan(project, plan, options.platform);
    if (publicTip !== undefined) await rememberPublished(project, publicTip);
    if (serverTip !== undefined) await this.lookForMissingWork(serverTip);
    const exposed = publicTip === undefined ? [] : await this.exposedBy(publicTip, publicFrom);
    await this.adoptSettings(exposed.length > 0);
    return done({ news, notices: [...this.notices], exposed, applied });
  }

  /** Every path either public version holds: the others are private. */
  private async publishedPaths(
    ...commits: (string | null | undefined)[]
  ): Promise<ReadonlySet<string>> {
    const paths = new Set<string>();
    for (const commit of commits)
      if (commit !== null && commit !== undefined)
        for (const file of (await filesOf(this.project.repo.git, commit)).keys()) paths.add(file);
    return paths;
  }

  private async ask(
    pending: FileConflict[],
    published: ReadonlySet<string>,
  ): Promise<{ result: ReceiveResult; pending: FileConflict[] }> {
    const { git } = this.project.complete;
    const conflicts: Conflict[] = [];
    for (const conflict of pending) conflicts.push(await describe(git, conflict, published));
    return { result: { status: 'conflicts', conflicts }, pending };
  }

  /** Applies what was decided, and what needs no decision. */
  private async decide(
    merge: { tree: string; conflicts: FileConflict[] },
    published: ReadonlySet<string>,
    leaving: ReadonlySet<string>,
  ): Promise<{ tree: string } | { conflicts: FileConflict[] }> {
    const { git } = this.project.complete;
    const changes = new Map<string, Version | null>();
    const open: FileConflict[] = [];
    for (const conflict of merge.conflicts) {
      const resolution = this.options.resolutions?.get(conflict.id);
      // One machine excluded it: it leaves the repository, and stays on this disk.
      const excluded = leaving.has(conflict.path) && (!conflict.mine || !conflict.theirs);
      const version = excluded ? null : await settle(git, conflict, resolution, published);
      if (version === undefined) open.push(conflict);
      else changes.set(conflict.path, version);
    }
    if (open.length > 0) return { conflicts: open };
    return { tree: await changeTree(git, merge.tree, changes, this.scratch) };
  }

  /** The work of the other machines. */
  private async joinPrivate(
    from: string | null,
    tip: string,
    published: ReadonlySet<string>,
  ): Promise<{ commit: string; parents: string[] } | { conflicts: FileConflict[] }> {
    const { project, options } = this;
    const { git } = project.complete;
    if (from === null || (await isAncestor(git, from, tip))) return { commit: tip, parents: [tip] };
    const merge = await mergeTrees(git, from, tip);
    const exclusions = [...project.record.exclusions, ...(await this.receivedExclusions(tip))];
    const leaving = await project.complete.excludedAmong(
      merge.conflicts.map((conflict) => conflict.path),
      exclusions,
    );
    const decided = await this.decide(merge, published, leaving);
    if ('conflicts' in decided) return decided;
    const parents = [from, tip];
    const commit = await commitTree(git, {
      tree: decided.tree,
      parents,
      message: options.messages.merge,
      identity: options.identities?.private,
      publicCommit: (await project.repo.head()) ?? undefined,
    });
    return { commit, parents };
  }

  /**
   * The public commits that the private history does not hold yet: made on the site of the
   * service, for instance. Without this step, the next send would undo them.
   */
  private async joinPublic(
    current: string | null,
    tip: string,
    publicFrom: string | null,
    serverTip: string | undefined,
    published: ReadonlySet<string>,
  ): Promise<{ tree: string } | { conflicts: FileConflict[] }> {
    const { project } = this;
    const { complete, repo } = project;
    const { git } = complete;
    await bringPublicCommits(project, tip);
    if (current === null) return { tree: await treeOf(git, tip) };
    // Already in the files: what this machine started from, and what the other one published.
    const included = publicFrom === null ? [] : [publicFrom];
    if (serverTip !== undefined) {
      const [latest] = await repo.presentCommits(await publicCommitsOf(git, serverTip));
      if (latest !== undefined) included.push(latest);
    }
    const base =
      (await commonAncestor(repo.git, tip, included)) ??
      (await commitTree(git, {
        tree: (await git(['mktree'], { input: '' })).stdout.toString('utf8').trim(),
        parents: [],
        message: 'Nothing in common',
        identity: this.options.identities?.public,
      }));
    if (base === tip) return { tree: await treeOf(git, current) };
    return this.decide(await mergeTrees(git, current, tip, base), published, new Set());
  }

  /**
   * The commit .git will be on. Local commits that were not sent are kept, joined to those of the
   * server. Where both changed the same file, the version of the server is taken: the one that was
   * decided is in the folder, and goes through every check with the next send.
   */
  private async nextPublicHead(from: string | null, tip: string): Promise<string> {
    const { repo } = this.project;
    const { git } = repo;
    if (from === null || (await isAncestor(git, from, tip))) return tip;
    const former = await lastPublished(this.project);
    if (former !== undefined && !(await isAncestor(git, former, tip))) {
      // The server forgot commits it had. Joining the histories would publish them again.
      this.notices.add('public-history-rewritten');
      await git(['update-ref', `refs/doublepush/former-${Date.now()}`, from]);
      return tip;
    }
    const { tree, conflicts } = await mergeTrees(git, from, tip);
    const theirs = new Map(conflicts.map((conflict) => [conflict.path, conflict.theirs]));
    return commitTree(git, {
      tree: await changeTree(git, tree, theirs, this.scratch),
      parents: [from, tip],
      message: `Merge remote changes into ${await repo.branch()}`,
      identity: this.options.identities?.public,
    });
  }

  private async receivedFile(commit: string | undefined): Promise<string | undefined> {
    if (commit === undefined) return undefined;
    const { git } = this.project.complete;
    const args = ['cat-file', 'blob', `${commit}:${PROJECT_FILE}`];
    const { code, stdout } = await git(args, { okCodes: [128] });
    return code === 0 ? stdout.toString('utf8') : undefined;
  }

  private async receivedExclusions(commit: string | undefined): Promise<readonly string[]> {
    const text = await this.receivedFile(commit);
    return (text === undefined ? undefined : parseProjectFile(text))?.exclusions ?? [];
  }

  /** The name and the exclusions travel with the project. Nothing else of that file is used. */
  private async adoptSettings(isExposed: boolean): Promise<void> {
    const { project } = this;
    const { record, store, complete } = project;
    const text = await readIfPresent(path.join(complete.root, PROJECT_FILE));
    const file = text === undefined ? undefined : parseProjectFile(text);
    const next: ProjectRecord = { ...record, ...(isExposed ? { hold: 'history-exposed' } : {}) };
    if (text !== undefined && file) {
      const after = createHash('sha256').update(text).digest('hex');
      next.undo = { ...record.undo, projectFile: { ...record.undo.projectFile, after } };
      // Received names are added to those of this machine: a file cannot shorten the list.
      const forbidden = [...new Set([...record.forbidden, ...file.forbidden])];
      if (
        forbidden.length > record.forbidden.length ||
        file.name !== record.name ||
        JSON.stringify(file.exclusions) !== JSON.stringify(record.exclusions)
      ) {
        Object.assign(next, { name: file.name, exclusions: file.exclusions, forbidden });
        this.notices.add('settings-received');
      }
      if (file.publicUrl !== null && record.publicRemote === null)
        this.notices.add('public-side-elsewhere');
    }
    await writeJson(store.record, projectRecordSchema.parse(next));
    Object.assign(record, next);
  }

  /** The other machine worked from a public commit that the public server does not have. */
  private async lookForMissingWork(serverTip: string): Promise<void> {
    const { repo, complete, record } = this.project;
    if (record.publicRemote === null) return;
    const [latest] = await publicCommitsOf(complete.git, serverTip);
    if (latest !== undefined && (await repo.presentCommits([latest])).length === 0)
      this.notices.add('public-work-missing');
  }

  /** Private content that came with the public history is online: its keys must be changed. */
  private async exposedBy(tip: string, former: string | null): Promise<Finding[]> {
    const guard = await this.project.guard();
    const known = former === null ? [] : [former];
    const findings = async (oid: string): Promise<Finding[]> =>
      (await guard.checkOutgoing([{ oid, name: 'history' }], known)).blocking.filter(
        (finding) => finding.barrier !== 'tracked-but-ignored',
      );
    // What was already there was dealt with when the project was added.
    const before = new Set(
      former === null ? [] : (await findings(former)).map((finding) => finding.fingerprint),
    );
    return (await findings(tip)).filter((finding) => !before.has(finding.fingerprint));
  }
}

function newsOf(state: SideState | undefined): SideNews {
  if (!state) return { status: 'skipped' };
  if ('error' in state) return { status: 'failed', error: state.error };
  return { status: isLate(state.relation) ? 'received' : 'nothing-new' };
}

const lateTip = (state: SideState | undefined): string | undefined =>
  state && 'relation' in state && isLate(state.relation) ? state.tip : undefined;

function done(options: {
  news: Record<Side, SideNews>;
  notices: ReceiveNotice[];
  exposed: Finding[];
  applied: Applied;
}): { result: ReceiveResult; pending: FileConflict[] } {
  const { news, notices, exposed, applied } = options;
  return { result: { status: 'done', ...news, notices, exposed, ...applied }, pending: [] };
}

/** Ends a reception that a crash interrupted. Cheap when there is none. */
export async function finishInterrupted(project: Project): Promise<Applied | undefined> {
  if (!(await exists(project.store.receive))) return undefined;
  return withLock(project.store.lock, () => resumeReceive(project));
}

/**
 * "Receive the news": joins the work of the other machines to that of this one. The folder is
 * only touched once every conflict is decided; until then, calling again with more resolutions
 * goes on from the start, so that nothing has to be remembered.
 */
export async function receiveAll(
  project: Project,
  servers: Servers,
  options: ReceiveOptions,
): Promise<{ result: ReceiveResult; pending: FileConflict[] }> {
  return withLock(project.store.lock, () => new Reception(project, options).run(servers));
}
