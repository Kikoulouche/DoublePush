import { access, chmod, constants, lstat, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { isInside, privateDirectory, readIfPresent, writeAtomic } from '../storage/files';
import { completeHook } from '../security/hookScript';
import { LOAD_ANY_NAME } from './merge';
import { isOid, type RunGit } from './objects';
import type { PublicRepo } from './publicRepo';
import { joinNul, runGit, splitNul } from './run';
import { isAbandoned } from '../../platform/processes';
import { assertServerUrl } from './url';

export const REMOTE = 'private';

/**
 * Where DoublePush prepares files, inside of the project. Only the exports of the database are
 * saved, whatever the exclusions say. The last rule that matches wins.
 */
const OWN_RULES = [
  '/.doublepush/*',
  '!/.doublepush/base/',
  '/.doublepush/base/*',
  '!/.doublepush/base/*.sql',
];

export interface Skipped {
  path: string;
  /**
   * nested-repository: Git would record a link, not the files.
   * unreadable: this user cannot open it.
   * invalid-name: the name is not valid Unicode.
   */
  reason: 'nested-repository' | 'unreadable' | 'invalid-name';
}

export interface PendingChange {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
}

export interface StageResult {
  /** What is NOT saved. The user must know: this repository is their backup. */
  skipped: Skipped[];
  /** Files that left the repository because an exclusion now covers them. */
  excluded: string[];
}

export interface Identity {
  name: string;
  email: string;
}

/** The author of the commits of each side. A missing one: what Git is configured with. */
export interface Identities {
  private?: Identity | undefined;
  public?: Identity | undefined;
}

/** Settings that must be the same on both sides, or files would look modified in only one. */
const SHARED_SETTINGS = [
  'core.autocrlf',
  'core.eol',
  'core.filemode',
  'core.ignorecase',
  'core.symlinks',
  'core.precomposeunicode',
];

/** What a repository keeps when it becomes the complete one: its format and its author. */
const KEPT_SETTINGS = /^(core\.repositoryformatversion|extensions\.\w+|user\.(name|email))$/;

export interface CreateOptions {
  /** The public repository, whose settings are followed. */
  source: PublicRepo;
  /** The project folder, when the public repository is still being prepared elsewhere. */
  root?: string;
  gitDir: string;
  privateUrl: string;
  allowInsecure?: boolean | undefined;
}

/** A path as a literal .gitattributes pattern. */
function attributePattern(file: string): string {
  const literal = `/${file}`.replace(/[\\*?[\]]/g, '\\$&');
  const quoted = literal
    .replace(/["\\]/g, '\\$&')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
  return `"${quoted}"`;
}

/** The repository that holds everything. Its .git lives outside of the project. */
export class CompleteRepo {
  readonly root: string;
  readonly gitDir: string;
  readonly privateUrl: string;

  private constructor(root: string, gitDir: string, privateUrl: string) {
    this.root = root;
    this.gitDir = gitDir;
    this.privateUrl = privateUrl;
  }

  /** An empty complete repository. */
  static async create(options: CreateOptions & { branch: string }): Promise<CompleteRepo> {
    const repo = await CompleteRepo.prepare(options);
    const { gitDir, branch } = options;
    await runGit(['check-ref-format', '--branch', branch], { cwd: repo.root });
    await mkdir(gitDir, { mode: 0o700 }); // fails if it exists: never reuse someone else's data
    await runGit(['init', '--quiet', '--bare', '--template=', `--initial-branch=${branch}`, '.'], {
      cwd: gitDir,
    });
    await repo.settle(options.source);
    return repo;
  }

  /** Starts from the whole history of a clean .git, which is left untouched. */
  static async cloneFrom(
    options: CreateOptions & { signal?: AbortSignal | undefined },
  ): Promise<CompleteRepo> {
    const repo = await CompleteRepo.prepare(options);
    const { gitDir, source, signal } = options;
    await mkdir(gitDir, { mode: 0o700 });
    const clone = ['clone', '--quiet', '--bare', '--no-hardlinks', '--template='];
    await runGit(
      ['-c', 'protocol.file.allow=always', ...clone, '--', await source.commonDirectory(), gitDir],
      { cwd: path.dirname(gitDir), signal },
    );
    await repo.settle(source);
    await repo.git(['reset', '--mixed', '--quiet']);
    return repo;
  }

  /** Takes over a copy of an existing .git, private history included. */
  static async adopt(options: CreateOptions): Promise<CompleteRepo> {
    const repo = await CompleteRepo.prepare(options);
    await chmod(options.gitDir, 0o700);
    await repo.settle(options.source);
    return repo;
  }

  private static async prepare(options: CreateOptions): Promise<CompleteRepo> {
    const { source, gitDir, privateUrl } = options;
    const root = options.root ?? source.root;
    assertServerUrl(privateUrl, options.allowInsecure ? { allowInsecure: true } : {});
    if (isInside(root, gitDir))
      throw new DoublePushError('invalid-input', 'The complete repository must be outside.');
    await privateDirectory(path.dirname(gitDir));
    return new CompleteRepo(root, gitDir, privateUrl);
  }

  /** Gives the repository settings of its own. Nothing of the former ones can redirect a push. */
  private async settle(source: PublicRepo): Promise<void> {
    const cwd = this.gitDir;
    const file = path.join(this.gitDir, 'config');
    const list = await runGit(['config', '--file', file, '--list', '-z'], { cwd });
    await rm(file);
    await rm(path.join(this.gitDir, 'config.worktree'), { force: true });
    for (const entry of splitNul(list.stdout)) {
      const at = entry.indexOf('\n');
      const name = at === -1 ? entry : entry.slice(0, at);
      if (KEPT_SETTINGS.test(name) && name !== 'extensions.worktreeconfig')
        await runGit(
          ['config', '--file', file, '--add', name, at === -1 ? 'true' : entry.slice(at + 1)],
          { cwd },
        );
    }
    await runGit(['config', '--file', file, 'core.bare', 'false'], { cwd });
    await runGit(['config', '--file', file, 'core.worktree', this.root], { cwd });
    await this.git(['remote', 'add', '--', REMOTE, this.privateUrl]);
    await this.configure(source);
  }

  static async open(options: {
    source: PublicRepo;
    gitDir: string;
    privateUrl: string;
  }): Promise<CompleteRepo> {
    const repo = new CompleteRepo(options.source.root, options.gitDir, options.privateUrl);
    await repo.configure(options.source);
    return repo;
  }

  private get hooks(): string {
    return path.join(this.gitDir, 'doublepush', 'hooks');
  }

  /** The only way to run a command on this repository. */
  readonly git: RunGit = (args, options = {}) => this.gitIn(this.root, args, options);

  /** Same thing, with the files in another folder: to prepare them aside. */
  gitIn(
    folder: string,
    args: readonly string[],
    options: Parameters<RunGit>[1] = {},
  ): ReturnType<RunGit> {
    return runGit(
      [
        `--git-dir=${this.gitDir}`,
        `--work-tree=${folder}`,
        '-c',
        `core.hooksPath=${this.hooks}`,
        // This one may run a program on every command.
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.safecrlf=false',
        '-c',
        'core.longpaths=true',
        '-c',
        'advice.addEmbeddedRepo=false',
        ...args,
      ],
      { ...options, cwd: folder },
    );
  }

  /** Settings may change between two sends, so they are applied each time. */
  private async configure(source: PublicRepo): Promise<void> {
    for (const name of SHARED_SETTINGS) {
      const value = await source.config(name);
      if (value !== undefined) await this.git(['config', name, value]);
      else await this.git(['config', '--unset-all', name], { okCodes: [5] });
    }
    await privateDirectory(this.hooks);
    // Applies to a push typed by hand as well.
    await this.git(['config', 'core.hooksPath', this.hooks]);
    await writeAtomic(path.join(this.hooks, 'pre-push'), completeHook(this.privateUrl), 0o700);
  }

  async remoteUrls(): Promise<string[]> {
    const names = (await this.git(['remote'])).stdout.toString('utf8').trim();
    if (names !== REMOTE) return [];
    const urls = new Set<string>();
    for (const push of [[], ['--push']]) {
      const { stdout } = await this.git(['remote', 'get-url', '--all', ...push, '--', REMOTE]);
      for (const url of stdout.toString('utf8').split(/\r?\n/)) if (url !== '') urls.add(url);
    }
    return [...urls];
  }

  async head(): Promise<string | undefined> {
    const args = ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'];
    const oid = (await this.git(args, { okCodes: [1] })).stdout.toString('utf8').trim();
    return isOid(oid) ? oid : undefined;
  }

  async branch(): Promise<string> {
    const { stdout } = await this.git(['symbolic-ref', '--short', 'HEAD']);
    return stdout.toString('utf8').trim();
  }

  private async list(args: readonly string[]): Promise<string[]> {
    return splitNul((await this.git(['ls-files', '-z', ...args])).stdout);
  }

  trackedPaths(): Promise<string[]> {
    return this.list(['--cached']);
  }

  private async withPaths(args: readonly string[], paths: Iterable<string>): Promise<void> {
    const input = joinNul(paths);
    if (input === '') return; // an empty list would mean "everything"
    await this.git(
      [
        ...LOAD_ANY_NAME,
        '--literal-pathspecs',
        ...args,
        '--pathspec-from-file=-',
        '--pathspec-file-nul',
      ],
      { input },
    );
  }

  /** Untracked files to be saved, those that cannot be, and what is already tracked. */
  private async survey(
    source: PublicRepo,
    exclusions: readonly string[],
  ): Promise<{
    byExclusions: string;
    publicPaths: Set<string>;
    tracked: Set<string>;
    skipped: Skipped[];
    toAdd: string[];
  }> {
    if (exclusions.some((line) => /[\0\r\n]/.test(line)))
      throw new DoublePushError('invalid-input', 'An exclusion must fit on one line.');
    const excludeFile = path.join(this.gitDir, 'doublepush', 'exclusions');
    await writeAtomic(excludeFile, [...exclusions, ...OWN_RULES].join('\n') + '\n');
    const byExclusions = `--exclude-from=${excludeFile}`;

    const publicPaths = new Set(await source.trackedPaths());
    const tracked = new Set(await this.list(['--cached']));
    const candidates = new Set(await this.list(['--others', byExclusions]));
    // An exclusion never removes from the private side what the public side has.
    for (const file of publicPaths) if (!tracked.has(file)) candidates.add(file);

    const skipped: Skipped[] = [];
    const toAdd: string[] = [];
    for (const file of candidates) {
      const reason = await this.obstacle(file, publicPaths);
      if (reason === 'absent') continue;
      if (reason) skipped.push({ path: file, reason });
      else toAdd.push(file);
    }
    return { byExclusions, publicPaths, tracked, skipped, toAdd };
  }

  /** What `stage` would find to record, without recording it. */
  async pending(
    source: PublicRepo,
    exclusions: readonly string[],
  ): Promise<{ changes: PendingChange[]; skipped: Skipped[] }> {
    const { toAdd, skipped } = await this.survey(source, exclusions);
    const { stdout } = await this.git([
      '--no-optional-locks',
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=no',
      '--no-renames',
      '--ignore-submodules=dirty',
    ]);
    const changes = splitNul(stdout).map((entry): PendingChange => {
      const deleted = entry[1] === 'D' || (entry[0] === 'D' && entry[1] === ' ');
      return { path: entry.slice(3), kind: deleted ? 'deleted' : 'modified' };
    });
    for (const file of toAdd) changes.push({ path: file, kind: 'added' });
    return { changes: changes.sort((a, b) => (a.path < b.path ? -1 : 1)), skipped };
  }

  /** Among these paths, those the exclusions cover, whether they exist or not. */
  async excludedAmong(
    files: readonly string[],
    exclusions: readonly string[],
  ): Promise<Set<string>> {
    if (files.length === 0 || exclusions.length === 0) return new Set();
    const own = path.join(this.gitDir, 'doublepush');
    const [index, rules] = [path.join(own, 'excluded.index'), path.join(own, 'excluded')];
    const env = { GIT_INDEX_FILE: index };
    const blob = await this.git(['hash-object', '-w', '--stdin'], { input: '' });
    const oid = blob.stdout.toString('utf8').trim();
    try {
      await writeAtomic(rules, exclusions.join('\n') + '\n');
      await this.git(['read-tree', '--empty'], { env });
      await this.git([...LOAD_ANY_NAME, 'update-index', '-z', '--index-info'], {
        env,
        input: joinNul(files.map((file) => `100644 ${oid}\t${file}`)),
      });
      const args = ['ls-files', '-z', '--cached', '--ignored', `--exclude-from=${rules}`];
      return new Set(splitNul((await this.git(args, { env })).stdout));
    } finally {
      await rm(index, { force: true });
      await rm(rules, { force: true });
    }
  }

  /** Records the whole project in the index: ignored files included, exclusions left out. */
  async stage(source: PublicRepo, exclusions: readonly string[]): Promise<StageResult> {
    await this.configure(source);
    await this.removeStaleLock();
    const { byExclusions, publicPaths, tracked, skipped, toAdd } = await this.survey(
      source,
      exclusions,
    );

    const excluded = (await this.list(['--cached', '--ignored', byExclusions])).filter(
      (file) => !publicPaths.has(file),
    );
    const leaving = new Set(excluded);
    const isPrivate = (file: string): boolean => !publicPaths.has(file) && !leaving.has(file);
    const changedRules = await this.keepBytesOf([...tracked, ...toAdd].filter(isPrivate));

    // A tracked file that became unreadable would make "add -u" fail for all the others.
    const blockedFiles: string[] = [];
    for (const file of tracked)
      if ((await this.obstacle(file, publicPaths)) === 'unreadable') blockedFiles.push(file);
    for (const file of blockedFiles) skipped.push({ path: file, reason: 'unreadable' });

    await this.withPaths(['rm', '--cached', '--quiet', '-r'], excluded);
    if (blockedFiles.length === 0) await this.git([...LOAD_ANY_NAME, 'add', '-u']);
    else {
      const blocked = new Set(blockedFiles);
      const readable = [...tracked].filter((file) => !blocked.has(file) && !leaving.has(file));
      await this.withPaths(['add', '-u'], readable);
    }
    const again: string[] = [];
    for (const file of changedRules)
      if (tracked.has(file) && (await this.obstacle(file, publicPaths)) === undefined)
        again.push(file);
    await this.withPaths(['add', '--renormalize'], again);
    await this.withPaths(['add', '-f'], toAdd);
    return { skipped, excluded };
  }

  /** Only DoublePush uses this repository: a lock without any Git at work comes from a crash. */
  private async removeStaleLock(): Promise<void> {
    const lock = path.join(this.gitDir, 'index.lock');
    if (await isAbandoned(lock, this.gitDir)) await rm(lock, { force: true });
  }

  private async obstacle(
    file: string,
    publicPaths: ReadonlySet<string>,
  ): Promise<Skipped['reason'] | 'absent' | undefined> {
    if (file.includes('\uFFFD')) return 'invalid-name';
    // A submodule is a link on the public side too, and must stay one.
    if (file.endsWith('/')) return 'nested-repository';
    const full = path.join(this.root, file);
    try {
      const info = await lstat(full);
      if (info.isDirectory()) return publicPaths.has(file) ? undefined : 'nested-repository';
      if (info.isFile()) await access(full, constants.R_OK);
      return undefined;
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'absent';
      if (code === 'EACCES' || code === 'EPERM') return 'unreadable';
      throw error;
    }
  }

  /**
   * Private files are kept byte for byte: a .env must come back exactly as it was. Public files
   * follow the same rules as in .git, except filters such as Git LFS: a pointer is not a backup.
   * Returns the files whose rule is new.
   */
  async keepBytesOf(files: readonly string[]): Promise<string[]> {
    const file = path.join(this.gitDir, 'info', 'attributes');
    const before = new Set((await readIfPresent(file))?.split('\n') ?? []);
    const rules = new Map(
      files.map((name) => [`${attributePattern(name)} -text -ident !working-tree-encoding`, name]),
    );
    await mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, ['* -filter', ...[...rules.keys()].sort()].join('\n') + '\n');
    return [...rules].filter(([rule]) => !before.has(rule)).map(([, name]) => name);
  }

  /** Commits the index. Returns undefined when there is nothing new. */
  async commit(options: {
    message: string;
    publicCommit?: string | undefined;
    identity?: Identity | undefined;
  }): Promise<string | undefined> {
    const { message, publicCommit, identity } = options;
    if (message.trim() === '') throw new DoublePushError('invalid-input', 'Empty message.');
    const diff = await this.git(['diff', '--cached', '--quiet', '--no-ext-diff'], { okCodes: [1] });
    if (diff.code === 0) return undefined;
    await this.git(
      [
        ...identityOptions(identity),
        '-c',
        'commit.gpgSign=false',
        'commit',
        '--quiet',
        '--file=-',
        ...(publicCommit === undefined ? [] : ['--trailer', `Commit-Public: ${publicCommit}`]),
      ],
      { input: message },
    );
    return this.head();
  }
}

export const identityOptions = (identity: Identity | undefined): string[] =>
  identity ? ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`] : [];
