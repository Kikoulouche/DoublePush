import { REMOTE } from '../git/completeRepo';
import { isOid, type RunGit } from '../git/objects';
import type { Project } from './project';

export interface HistorySide {
  oid: string;
  /** The server had it, the last time it was contacted. */
  sent: boolean;
}

export interface HistoryEntry {
  subject: string;
  /** ISO 8601. */
  at: string;
  private?: HistorySide;
  public?: HistorySide;
}

interface Commit {
  oid: string;
  at: number;
  subject: string;
  publicOid: string | undefined;
}

const LIMIT = 200;

async function log(git: RunGit, tip: string): Promise<Commit[]> {
  const format = '%H%x1f%ct%x1f%s%x1f%(trailers:key=Commit-Public,valueonly,separator=%x2C)%x1e';
  const { stdout } = await git(['log', `--max-count=${LIMIT}`, `--format=${format}`, tip, '--']);
  return stdout
    .toString('utf8')
    .split('\x1e')
    .map((record) => record.replace(/^\r?\n/, '').split('\x1f'))
    .filter((fields) => fields.length === 4)
    .map(([oid = '', at = '', subject = '', trailer = '']) => {
      const publicOid = trailer.trim().split(',').at(-1) ?? '';
      return { oid, at: Number(at), subject, publicOid: isOid(publicOid) ? publicOid : undefined };
    });
}

/** The last commit known to be on the server. */
export async function sentTip(
  git: RunGit,
  remote: string,
  branch: string,
): Promise<string | undefined> {
  const args = ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${branch}^{commit}`];
  const oid = (await git(args, { okCodes: [1, 128] })).stdout.toString('utf8').trim();
  return isOid(oid) ? oid : undefined;
}

/** Commits of this machine the server is not known to have. */
export async function unsentCommits(
  git: RunGit,
  head: string | undefined,
  tip: string | undefined,
): Promise<Set<string>> {
  if (head === undefined) return new Set();
  const args = ['rev-list', head, ...(tip === undefined ? [] : [`^${tip}`]), '--'];
  const text = (await git(args)).stdout.toString('utf8');
  return new Set(text.split('\n').filter((oid) => oid !== ''));
}

/** Both histories as one: a private commit and the public one it goes with share a line. */
export async function readHistory(project: Project): Promise<HistoryEntry[]> {
  const { repo, complete, record } = project;
  const [privateHead, publicHead] = [await complete.head(), await repo.head()];

  const privateTip = await sentTip(complete.git, REMOTE, await complete.branch());
  const privateUnsent = await unsentCommits(complete.git, privateHead, privateTip);
  const privateCommits = privateHead === undefined ? [] : await log(complete.git, privateHead);

  const showPublic = record.publicRemote !== null && publicHead !== undefined;
  const publicCommits = showPublic ? await log(repo.git, publicHead) : [];
  const publicTip = showPublic
    ? await sentTip(repo.git, record.publicRemote ?? '', await repo.branch())
    : undefined;
  const publicUnsent = showPublic
    ? await unsentCommits(repo.git, publicHead, publicTip)
    : new Set<string>();

  const waiting = new Map(publicCommits.map((commit) => [commit.oid, commit]));
  const entries: { time: number; entry: HistoryEntry }[] = [];
  // Oldest first: the first private commit made after a public one is the one it goes with.
  for (const commit of [...privateCommits].reverse()) {
    const pair = waiting.get(commit.publicOid ?? '') ?? waiting.get(commit.oid);
    if (pair) waiting.delete(pair.oid);
    entries.push({
      time: commit.at,
      entry: {
        subject: commit.subject,
        at: new Date(commit.at * 1000).toISOString(),
        private: { oid: commit.oid, sent: !privateUnsent.has(commit.oid) },
        ...(pair ? { public: { oid: pair.oid, sent: !publicUnsent.has(pair.oid) } } : {}),
      },
    });
  }
  for (const commit of [...waiting.values()].reverse())
    entries.push({
      time: commit.at,
      entry: {
        subject: commit.subject,
        at: new Date(commit.at * 1000).toISOString(),
        public: { oid: commit.oid, sent: !publicUnsent.has(commit.oid) },
      },
    });
  // Stable for commits of the same second, which stay in the order they were made.
  return entries
    .reverse()
    .sort((a, b) => b.time - a.time)
    .map(({ entry }) => entry);
}

/**
 * The private commit that holds a public one with its private files, as they were last. Only the
 * commits made by DoublePush say so: an older one, that both sides share, has no private file.
 */
export async function privateCommitFor(
  { complete }: Project,
  publicOid: string,
): Promise<string | undefined> {
  const head = await complete.head();
  if (head === undefined) return undefined;
  return (await log(complete.git, head)).find((commit) => commit.publicOid === publicOid)?.oid;
}
