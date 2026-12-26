import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { isMissing } from '../storage/files';
import { isOid, type RunGit } from './objects';
import { joinNul, runGit, splitNul } from './run';

export interface Change {
  path: string;
  kind: 'modified' | 'deleted' | 'untracked';
}

const IN_PROGRESS = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
  'rebase-merge',
  'rebase-apply',
];

/** To look at a folder that is not trusted yet: writes nothing, and starts none of its programs. */
const INSPECT = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath='];

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/** The project's own .git, the one the code editor sees. Nothing private may ever enter it. */
export class PublicRepo {
  readonly root: string;
  readonly prefix: readonly string[];

  private constructor(root: string, prefix: readonly string[]) {
    this.root = root;
    this.prefix = prefix;
  }

  /** Opens the repository of this exact folder, never the one of a parent folder. */
  static async open(root: string, options: { inspect?: boolean } = {}): Promise<PublicRepo> {
    const resolved = await realpath(root);
    const repo = new PublicRepo(resolved, options.inspect ? INSPECT : []);
    try {
      const { stdout } = await repo.git(['rev-parse', '--show-toplevel']);
      const top = await realpath(stdout.toString('utf8').replace(/\r?\n$/, ''));
      if (path.relative(top, resolved) === '') return repo;
    } catch (error) {
      throw new DoublePushError('not-a-repository', 'This folder has no usable Git repository.', {
        cause: error,
      });
    }
    throw new DoublePushError('not-a-repository', 'This folder is inside another repository.');
  }

  readonly git: RunGit = (args, options = {}) => {
    // Forced additions are what let ignored files through: they do not exist on this side.
    if (args.includes('add') && args.some((arg) => arg === '-f' || arg === '--force'))
      throw new DoublePushError(
        'git-forbidden',
        'Forced additions are forbidden in this repository.',
      );
    return runGit([...this.prefix, ...args], { ...options, cwd: this.root });
  };

  private async line(args: readonly string[], okCodes: readonly number[] = []): Promise<string> {
    return (await this.git(args, { okCodes })).stdout.toString('utf8').replace(/\r?\n$/, '');
  }

  /** A path inside .git, wherever it really is (worktrees and submodules move it). */
  async gitPath(name: string): Promise<string> {
    return path.resolve(this.root, await this.line(['rev-parse', '--git-path', name]));
  }

  async commonDirectory(): Promise<string> {
    return realpath(path.resolve(this.root, await this.line(['rev-parse', '--git-common-dir'])));
  }

  /** The commit HEAD points to, or undefined in a repository without any commit. */
  async head(): Promise<string | undefined> {
    const oid = await this.line(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], [1]);
    return isOid(oid) ? oid : undefined;
  }

  async branch(): Promise<string> {
    const name = await this.line(['symbolic-ref', '--quiet', '--short', 'HEAD'], [1]);
    if (name === '') throw new DoublePushError('detached-head', 'No branch is checked out.');
    return name;
  }

  /** Refuses to work in the middle of a merge, a rebase, or outside of a branch. */
  async assertReady(): Promise<void> {
    for (const name of IN_PROGRESS)
      if (await exists(await this.gitPath(name)))
        throw new DoublePushError(
          'operation-in-progress',
          `An operation is in progress (${name}).`,
        );
    if ((await this.git(['ls-files', '--unmerged', '-z'])).stdout.length > 0)
      throw new DoublePushError('operation-in-progress', 'Some conflicts are not resolved.');
    await this.branch();
  }

  /** What a commit would record. Ignored files are not listed. */
  async changes(): Promise<Change[]> {
    const { stdout } = await this.git([
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--no-renames',
      '--ignore-submodules=dirty',
    ]);
    return splitNul(stdout).map((entry) => {
      const file = entry.slice(3);
      if (entry.startsWith('??')) return { path: file, kind: 'untracked' };
      // Second column: the working folder. First column: the index.
      const deleted = entry[1] === 'D' || (entry[0] === 'D' && entry[1] === ' ');
      return { path: file, kind: deleted ? 'deleted' : 'modified' };
    });
  }

  async trackedPaths(): Promise<string[]> {
    return splitNul((await this.git(['ls-files', '-z'])).stdout);
  }

  /** Tracked files that .gitignore, or the forbidden list, says should not be. */
  async trackedButIgnored(): Promise<string[]> {
    return splitNul((await this.git(['ls-files', '-ci', '-z', '--exclude-standard'])).stdout);
  }

  /** Among these paths, those the ignore rules cover, tracked or not. */
  async ignoredAmong(paths: readonly string[]): Promise<string[]> {
    if (paths.length === 0) return [];
    const { stdout } = await this.git(['check-ignore', '--no-index', '--stdin', '-z'], {
      input: joinNul(paths),
      okCodes: [1],
    });
    return splitNul(stdout);
  }

  async config(name: string): Promise<string | undefined> {
    const { code, stdout } = await this.git(['config', '--get', name], { okCodes: [1] });
    return code === 0 ? stdout.toString('utf8').replace(/\r?\n$/, '') : undefined;
  }

  /** Every address this repository can fetch from or push to, after "insteadOf" rewriting. */
  async remoteUrls(): Promise<{ name: string; url: string }[]> {
    const names = (await this.line(['remote'])).split('\n').filter((name) => name !== '');
    const urls: { name: string; url: string }[] = [];
    for (const name of names)
      for (const push of [[], ['--push']]) {
        const text = await this.line(['remote', 'get-url', '--all', ...push, '--', name], [2, 128]);
        for (const url of text.split('\n')) if (url !== '') urls.push({ name, url });
      }
    return urls;
  }

  /** Among these commits, those this repository has. */
  async presentCommits(oids: Iterable<string>): Promise<string[]> {
    const present: string[] = [];
    for (const oid of new Set(oids)) {
      if (!isOid(oid)) continue;
      const args = ['cat-file', '-e', `${oid}^{commit}`];
      if ((await this.git(args, { okCodes: [1, 128] })).code === 0) present.push(oid);
    }
    return present;
  }

  /** How many commits lead to `from` and to none of the others. */
  async countCommits(from: string, others: readonly string[]): Promise<number> {
    const input = [from, ...others.map((oid) => `^${oid}`)].join('\n') + '\n';
    const { stdout } = await this.git(['rev-list', '--count', '--stdin'], { input });
    return Number(stdout.toString('utf8'));
  }
}
