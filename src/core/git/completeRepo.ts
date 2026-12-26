import { access, constants, lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { privateDirectory, readIfPresent, writeAtomic } from '../storage/files';
import { completeHook } from '../security/hookScript';
import { isOid, type RunGit } from './objects';
import type { PublicRepo } from './publicRepo';
import { joinNul, runGit, splitNul } from './run';
import { assertServerUrl } from './url';

export const REMOTE = 'private';

export const DEFAULT_EXCLUSIONS: readonly string[] = [
  'node_modules/',
  '.venv/',
  'venv/',
  '__pycache__/',
  '.pytest_cache/',
  '.ruff_cache/',
  'dist/',
  'build/',
  'out/',
  'target/',
  'bin/Debug/',
  'bin/Release/',
  'obj/',
  '.next/',
  '.vite/',
  '.expo/',
  '.gradle/',
  'Thumbs.db',
  'desktop.ini',
  '.DS_Store',
  '.directory',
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

/** Settings that must be the same on both sides, or files would look modified in only one. */
const SHARED_SETTINGS = [
  'core.autocrlf',
  'core.eol',
  'core.filemode',
  'core.ignorecase',
  'core.symlinks',
  'core.precomposeunicode',
];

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

  static async create(options: {
    source: PublicRepo;
    gitDir: string;
    privateUrl: string;
    branch: string;
    allowInsecure?: boolean;
  }): Promise<CompleteRepo> {
    const { source, gitDir, privateUrl, branch } = options;
    assertServerUrl(privateUrl, options.allowInsecure ? { allowInsecure: true } : {});
    if (
      !path.relative(source.root, gitDir).startsWith('..') &&
      !path.isAbsolute(path.relative(source.root, gitDir))
    )
      throw new DoublePushError('invalid-input', 'The complete repository must be outside.');
    await runGit(['check-ref-format', '--branch', branch], { cwd: source.root });

    await privateDirectory(path.dirname(gitDir));
    await mkdir(gitDir, { mode: 0o700 }); // fails if it exists: never reuse someone else's data
    await runGit(['init', '--quiet', '--bare', `--initial-branch=${branch}`, '.'], { cwd: gitDir });
    const repo = new CompleteRepo(source.root, gitDir, privateUrl);
    await runGit(['config', 'core.bare', 'false'], { cwd: gitDir });
    await runGit(['config', 'core.worktree', source.root], { cwd: gitDir });
    await repo.git(['remote', 'add', '--', REMOTE, privateUrl]);
    await repo.configure(source);
    return repo;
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
  readonly git: RunGit = (args, options = {}) =>
    runGit(
      [
        `--git-dir=${this.gitDir}`,
        `--work-tree=${this.root}`,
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
      { ...options, cwd: this.root },
    );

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

  private async withPaths(args: readonly string[], paths: Iterable<string>): Promise<void> {
    const input = joinNul(paths);
    if (input === '') return; // an empty list would mean "everything"
    await this.git(
      ['--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'],
      { input },
    );
  }

  /** Records the whole project in the index: ignored files included, exclusions left out. */
  async stage(source: PublicRepo, exclusions: readonly string[]): Promise<StageResult> {
    if (exclusions.some((line) => /[\0\r\n]/.test(line)))
      throw new DoublePushError('invalid-input', 'An exclusion must fit on one line.');
    await this.configure(source);
    const excludeFile = path.join(this.gitDir, 'doublepush', 'exclusions');
    await writeAtomic(excludeFile, exclusions.join('\n') + '\n');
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
    if (blockedFiles.length === 0) await this.git(['add', '-u']);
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
  private async keepBytesOf(files: readonly string[]): Promise<string[]> {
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
