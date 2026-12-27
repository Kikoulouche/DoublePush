import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { PublicRepo } from '../git/publicRepo';
import { isOid, isSubmodule, listIndex } from '../git/objects';
import { runGit, splitNul } from '../git/run';
import { assertServerUrl } from '../git/url';
import { redactUrls } from '../redact';
import { Allowances } from '../security/allowances';
import type { DenyList } from '../security/denylist';
import type { Finding } from '../security/findings';
import { PublicGuard } from '../security/guard';
import { isInside, isMissing, readIfPresent, realLocation } from '../storage/files';
import { exists } from './copy';
import { suggestGitignore, type GitignoreSuggestion } from './gitignore';
import { parseProjectFile, PROJECT_FILE, type ProjectFile } from './projectFile';

/**
 * clean: case A, .git holds nothing private that is not already online.
 * mixed: case B, private content is in .git.
 * empty: case C, no .git, or one without any commit.
 */
export type Situation = 'clean' | 'mixed' | 'empty';

/** Why this folder cannot be added as it is. */
export type Obstacle =
  | 'operation-in-progress'
  | 'detached-head'
  | 'separate-git-folder'
  | 'linked-worktrees'
  | 'shallow-history'
  | 'partial-clone'
  | 'mixed-with-submodules'
  | 'damaged-repository';

export type Warning =
  | 'inside-another-repository'
  | 'credentials-in-address'
  | 'push-address-changed'
  | 'online-history-unknown'
  | 'runs-programs'
  | 'invalid-project-file'
  | 'unreadable-folders'
  | 'stash';

export interface RemoteInfo {
  name: string;
  /** Without credentials. */
  url: string;
  pushUrl: string;
  /** A service whose repositories are usually public. */
  looksPublic: boolean;
}

export interface Analysis {
  root: string;
  name: string;
  situation: Situation;
  hasGitFolder: boolean;
  branch: string;
  remotes: RemoteInfo[];
  /** Undefined means case D: no public repository yet. */
  publicRemote: RemoteInfo | undefined;
  obstacles: Obstacle[];
  warnings: Warning[];
  /** Private content found in .git, and not online as far as we know. */
  privateFindings: Finding[];
  /** Private content that is already online: these keys must be changed. */
  exposedFindings: Finding[];
  /** Commits only this machine has. In case B their detail stays on the private side. */
  unpublishedCommits: number;
  otherBranches: string[];
  gitignore: GitignoreSuggestion | undefined;
  suggested: ProjectFile | undefined;
  /** Accept false alarms here, then analyse again. */
  allowances: Allowances;
  /** Tells whether .git changed since the analysis. */
  state: string;
}

const PUBLIC_HOSTS = /^(github\.com|codeberg\.org|gitlab\.com|bitbucket\.org)$/i;
const RUNS_PROGRAMS =
  /^(core\.(hookspath|sshcommand|fsmonitor|editor|pager|askpass|gitproxy)|credential\..*|filter\..*|diff\..*\.(command|textconv)|merge\..*\.driver|alias\..*|include.*)$/i;

function hostOf(url: string): string {
  if (URL.canParse(url) && /:\/\//.test(url)) return new URL(url).hostname;
  return /^(?:[^@/]+@)?([^:/\\]+):/.exec(url)?.[1] ?? '';
}

/** Resolves the folder, and refuses those that cannot be a project. */
export async function resolveProjectRoot(folder: string, dataDirectory: string): Promise<string> {
  const root = await realpath(folder);
  if (!(await lstat(root)).isDirectory())
    throw new DoublePushError('unsupported-project', 'This is not a folder.');
  const data = await realLocation(dataDirectory);
  if (path.dirname(root) === root || isInside(root, os.homedir()) || isInside(root, data))
    throw new DoublePushError('unsupported-project', 'This folder is too broad to be a project.');
  if (isInside(data, root) || root.split(path.sep).includes('.git'))
    throw new DoublePushError('unsupported-project', 'This folder belongs to a program.');
  return root;
}

async function isInsideRepository(root: string): Promise<boolean> {
  for (let folder = path.dirname(root); ; folder = path.dirname(folder)) {
    if (await exists(path.join(folder, '.git'))) return true;
    if (path.dirname(folder) === folder) return false;
  }
}

/** Changes as soon as a commit, a branch, a stash or the index does. */
export async function repositoryState(root: string): Promise<string> {
  const git = path.join(root, '.git');
  if (!(await exists(git))) return 'none';
  const hash = createHash('sha256');
  const inspect = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];
  const refs = await runGit([...inspect, 'for-each-ref'], { cwd: root });
  hash.update(refs.stdout);
  for (const name of ['HEAD', 'index', 'config'])
    try {
      hash.update(`\0${name}\0`).update(await readFile(path.join(git, name)));
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  return hash.digest('hex');
}

/** Commits the public server announces. Asked from a neutral folder, so that no setting of the
 * analysed project can choose a program to run. */
async function announcedTips(url: string): Promise<string[] | undefined> {
  try {
    assertServerUrl(url, { allowInsecure: true });
    const { stdout } = await runGit(['ls-remote', '--quiet', '--', url], {
      cwd: os.tmpdir(),
      timeoutMs: 15_000,
    });
    const lines = stdout.toString('utf8').split('\n');
    return lines.map((line) => line.split('\t')[0] ?? '').filter(isOid);
  } catch {
    return undefined;
  }
}

const isPrivateContent = (finding: Finding): boolean => finding.barrier !== 'tracked-but-ignored';

export interface AnalyzeOptions {
  folder: string;
  dataDirectory: string;
  deny: DenyList;
  /** The name of the public remote, when the user corrects the guess. null: there is none. */
  publicRemote?: string | null | undefined;
  /** From a former analysis, with the false alarms accepted since. */
  allowances?: Allowances | undefined;
  signal?: AbortSignal | undefined;
}

/** Looks at a folder and says what adding it involves. Modifies nothing in it. */
export async function analyzeProject(options: AnalyzeOptions): Promise<Analysis> {
  const { signal } = options;
  const root = await resolveProjectRoot(options.folder, options.dataDirectory);
  const allowances = options.allowances ?? Allowances.temporary();
  const obstacles = new Set<Obstacle>();
  const warnings = new Set<Warning>();

  if (await isInsideRepository(root)) warnings.add('inside-another-repository');
  const hasIgnore = await exists(path.join(root, '.gitignore'));
  const projectFile = await readIfPresent(path.join(root, PROJECT_FILE));
  const suggested = projectFile === undefined ? undefined : parseProjectFile(projectFile);
  const deny = options.deny.with(suggested?.forbidden ?? []);
  if (projectFile !== undefined && !suggested) warnings.add('invalid-project-file');

  const analysis: Analysis = {
    root,
    name: path.basename(root),
    situation: 'empty',
    hasGitFolder: await exists(path.join(root, '.git')),
    branch: 'main',
    remotes: [],
    publicRemote: undefined,
    obstacles: [],
    warnings: [],
    privateFindings: [],
    exposedFindings: [],
    unpublishedCommits: 0,
    otherBranches: [],
    gitignore: hasIgnore ? undefined : await suggestGitignore(root),
    suggested,
    allowances,
    state: 'none',
  };
  const finish = (): Analysis => ({
    ...analysis,
    obstacles: [...obstacles],
    warnings: [...warnings],
  });
  if (!analysis.hasGitFolder) return finish();

  if (!(await lstat(path.join(root, '.git'))).isDirectory()) {
    // A submodule, a linked worktree, or a link to somewhere else.
    obstacles.add('separate-git-folder');
    return finish();
  }
  let repo: PublicRepo;
  try {
    repo = await PublicRepo.open(root, { inspect: true });
    analysis.state = await repositoryState(root);
  } catch {
    obstacles.add('damaged-repository');
    return finish();
  }

  try {
    await repo.assertReady();
  } catch (error) {
    if (!(error instanceof DoublePushError)) throw error;
    obstacles.add(error.code === 'detached-head' ? 'detached-head' : 'operation-in-progress');
  }
  if (!obstacles.has('detached-head')) analysis.branch = await repo.branch();

  const git = path.join(root, '.git');
  if ((await readdir(path.join(git, 'worktrees')).catch((): string[] => [])).length > 0)
    obstacles.add('linked-worktrees');
  if (await exists(path.join(git, 'shallow'))) obstacles.add('shallow-history');

  const names = splitNul(
    (await repo.git(['config', '--local', '--list', '--name-only', '-z'])).stdout,
  );
  if (names.some((name) => /^(extensions\.partialclone|remote\..*\.promisor)$/i.test(name)))
    obstacles.add('partial-clone');
  const hooks = await readdir(path.join(git, 'hooks')).catch((): string[] => []);
  if (names.some((name) => RUNS_PROGRAMS.test(name)) || hooks.some((n) => !n.endsWith('.sample')))
    warnings.add('runs-programs');

  // --- Remotes
  const remoteNames = (await repo.git(['remote'])).stdout.toString('utf8').split('\n');
  const rawUrls = new Map<string, string>();
  for (const name of remoteNames.filter((item) => item !== '')) {
    const url = (await repo.config(`remote.${name}.url`)) ?? '';
    const pushUrl = (await repo.config(`remote.${name}.pushurl`)) ?? url;
    if ([url, pushUrl].some((item) => redactUrls(item) !== item))
      warnings.add('credentials-in-address');
    rawUrls.set(name, url);
    analysis.remotes.push({
      name,
      url: redactUrls(url),
      pushUrl: redactUrls(pushUrl),
      looksPublic: PUBLIC_HOSTS.test(hostOf(url)),
    });
  }
  const pick = (test: (remote: RemoteInfo) => boolean): RemoteInfo | undefined =>
    analysis.remotes.find(test);
  if (options.publicRemote === undefined)
    analysis.publicRemote =
      pick((remote) => remote.name === 'github') ?? pick((remote) => remote.looksPublic);
  else if (options.publicRemote !== null) {
    analysis.publicRemote = pick((remote) => remote.name === options.publicRemote);
    if (!analysis.publicRemote)
      throw new DoublePushError('invalid-input', 'This remote does not exist.');
  }
  const { publicRemote } = analysis;
  if (publicRemote && publicRemote.pushUrl !== publicRemote.url)
    warnings.add('push-address-changed');

  // --- History
  const head = await repo.head();
  const format = '--format=%(objectname) %(objecttype) %(*objecttype) %(refname)';
  const refs = (await repo.git(['for-each-ref', format])).stdout
    .toString('utf8')
    .split('\n')
    .map((line) => /^(\S+) (\S+) (\S*) (.+)$/.exec(line))
    .filter((match) => match !== null)
    .map(([, oid = '', type = '', target = '', name = '']) => ({
      oid,
      name,
      isCommit: type === 'commit' || target === 'commit',
    }));
  if (refs.some((ref) => ref.name === 'refs/stash')) warnings.add('stash');
  if (head === undefined && refs.length === 0) return finish();

  analysis.otherBranches = refs
    .filter((ref) => ref.name.startsWith('refs/heads/'))
    .map((ref) => ref.name.slice('refs/heads/'.length))
    .filter((name) => name !== analysis.branch);

  // What cannot be read to the end cannot be declared clean either.
  let guard: PublicGuard;
  try {
    guard = await PublicGuard.create({ repo, deny, allowances, signal });
    if (guard.unreadable.length > 0) warnings.add('unreadable-folders');

    let online: string[] = [];
    if (publicRemote) {
      const announced = await announcedTips(rawUrls.get(publicRemote.name) ?? '');
      const remembered = refs
        .filter((ref) => ref.isCommit && ref.name.startsWith(`refs/remotes/${publicRemote.name}/`))
        .map((ref) => ref.oid);
      online = await repo.presentCommits(announced ?? remembered);
      if (announced === undefined || online.length < new Set(announced).size)
        warnings.add('online-history-unknown');
    }
    const named = (oid: string): { oid: string; name: string } => ({ oid, name: 'history' });
    const exposed = (await guard.checkOutgoing(online.map(named), [])).blocking;
    analysis.exposedFindings = exposed.filter(isPrivateContent);
    const known = new Set(exposed.map((finding) => finding.fingerprint));

    const tips = refs.filter((ref) => ref.isCommit).map((ref) => named(ref.oid));
    const local = (await guard.checkOutgoing(tips, online)).blocking;
    analysis.privateFindings = local.filter(
      (finding) => isPrivateContent(finding) && !known.has(finding.fingerprint),
    );
    if (head !== undefined) analysis.unpublishedCommits = await repo.countCommits(head, online);
  } catch (error) {
    if (!(error instanceof DoublePushError)) throw error;
    if (error.code !== 'git-failed') throw error;
    obstacles.add('damaged-repository');
    return finish();
  }

  analysis.situation = analysis.privateFindings.length > 0 ? 'mixed' : 'clean';
  if (analysis.situation === 'mixed') {
    const modules = await readdir(path.join(git, 'modules')).catch((): string[] => []);
    if (modules.length > 0 || (await listIndex(repo.git)).some(isSubmodule))
      obstacles.add('mixed-with-submodules');
  }
  return finish();
}
