import { DoublePushError } from '../errors';
import { identityOptions, REMOTE, type Identity } from '../git/completeRepo';
import { isAncestor } from '../git/merge';
import { isOid, type RunGit } from '../git/objects';
import { listServer, overNetwork, explainRemoteError } from '../git/remote';
import { GitError } from '../git/run';
import { privateCommitFor } from '../projects/history';
import type { Project } from '../projects/project';
import {
  assertCompleteDestination,
  assertNotLinked,
  assertPublicDestination,
} from '../security/destination';
import type { Finding } from '../security/findings';
import { assertPrivate } from '../security/visibility';
import { withLock } from '../storage/lock';
import { NO_REDIRECTION, publicPushUrl } from '../sync/push';
import { accessTo, failure, type Servers, type SideResult } from '../sync/send';
import type { GitAuth } from '../credentials/auth';
import {
  compareVersions,
  formatVersion,
  nextVersion,
  parseVersion,
  readChange,
  suggestedStep,
  type Change,
  type Step,
} from './semver';

export interface Tag {
  name: string;
  /** The public commit it names. */
  commit: string;
  at: string;
}

export interface Versions {
  /** The most recent version first. */
  tags: Tag[];
  /** Without any version yet, there is only one proposal. */
  proposals: { step: Step | 'first'; name: string }[];
  suggested: string;
  /** What the version of that commit brings, made or not. */
  changes: Change[];
  /** The commit a new version would name. null: the public side has none. */
  head: string | null;
  /** The version that already names that commit. */
  named: string | null;
}

const MAXIMUM_CHANGES = 200;

async function readTags(git: RunGit): Promise<Tag[]> {
  const format = '%(refname:strip=2)%00%(objectname)%00%(*objectname)%00%(creatordate:unix)';
  const { stdout } = await git(['for-each-ref', `--format=${format}`, 'refs/tags']);
  const tags: Tag[] = [];
  for (const line of stdout.toString('utf8').split('\n')) {
    const [name = '', oid = '', peeled = '', at = ''] = line.split('\0');
    if (parseVersion(name) === undefined) continue;
    const date = new Date(Number(at) * 1000).toISOString();
    tags.push({ name, commit: peeled === '' ? oid : peeled, at: date });
  }
  const order = (tag: Tag) => parseVersion(tag.name) ?? { ...FIRST };
  return tags.sort((a, b) => compareVersions(order(b), order(a)));
}

const FIRST = { prefix: 'v', major: 0, minor: 1, patch: 0, prerelease: '' };

/** The versions of the public side, and what the next one could be. Contacts nobody. */
export async function readVersions(project: Project): Promise<Versions> {
  const { repo } = project;
  const tags = await readTags(repo.git);
  const head = (await repo.head()) ?? null;
  const last = tags[0];
  const version = last && parseVersion(last.name);
  const changes: Change[] = [];
  if (head !== null) {
    // From the version before: the one of this very commit is described by the same changes.
    let known: string[] = [];
    for (const { commit } of tags)
      if (commit !== head && (await isAncestor(repo.git, commit, head))) {
        known = [`^${commit}`];
        break;
      }
    const args = ['log', `--max-count=${MAXIMUM_CHANGES}`, '--no-merges', '--format=%s%x1f%b%x1e'];
    const { stdout } = await repo.git([...args, head, ...known, '--']);
    for (const record of stdout.toString('utf8').split('\x1e')) {
      const [subject = '', body = ''] = record.trim().split('\x1f');
      if (subject !== '') changes.push(readChange(subject, body));
    }
  }
  const named = tags.find(({ commit }) => commit === head)?.name ?? null;
  const common = { tags, changes, head, named };
  if (!version) {
    const name = formatVersion(FIRST);
    return { ...common, proposals: [{ step: 'first', name }], suggested: name };
  }
  const steps: Step[] = ['patch', 'minor', 'major'];
  return {
    ...common,
    proposals: steps.map((step) => ({ step, name: formatVersion(nextVersion(version, step)) })),
    suggested: formatVersion(nextVersion(version, suggestedStep(changes, version))),
  };
}

export interface TagResult {
  public: SideResult;
  private: SideResult;
}

const tagOid = async (git: RunGit, name: string): Promise<string | undefined> => {
  const args = ['rev-parse', '--verify', '--quiet', `refs/tags/${name}`];
  const oid = (await git(args, { okCodes: [1, 128] })).stdout.toString('utf8').trim();
  return isOid(oid) ? oid : undefined;
};

const commitOf = async (git: RunGit, oid: string): Promise<string> =>
  (await git(['rev-parse', '--verify', `${oid}^{commit}`])).stdout.toString('utf8').trim();

/** An annotated tag, that no reference names yet: it can be checked before it exists. */
async function makeTag(
  git: RunGit,
  name: string,
  commit: string,
  identity: Identity | undefined,
): Promise<string> {
  const ident = await git([...identityOptions(identity), 'var', 'GIT_COMMITTER_IDENT']);
  const tagger = ident.stdout.toString('utf8').trim();
  const input = `object ${commit}\ntype commit\ntag ${name}\ntagger ${tagger}\n\n${name}\n`;
  return (await git(['mktag'], { input })).stdout.toString('utf8').trim();
}

/** The zeros: only if there is no such reference yet. A tag never moves. */
const nameTag = (git: RunGit, name: string, oid: string): ReturnType<RunGit> =>
  git(['update-ref', `refs/tags/${name}`, oid, '0'.repeat(oid.length)]);

async function pushTag(
  git: RunGit,
  prefix: readonly string[],
  remote: string,
  name: string,
  oid: string,
  options: { auth: GitAuth; signal: AbortSignal | undefined },
): Promise<SideResult> {
  const args = [...prefix, 'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no'];
  const target = ['--', remote, `${oid}:refs/tags/${name}`];
  const all = [...args, ...target];
  const { code, stdout, stderr } = await overNetwork(git, all, { ...options, okCodes: [1] });
  const answer = stdout.toString('utf8');
  if (code === 0) return { status: /^=\t/m.test(answer) ? 'up-to-date' : 'sent' };
  if (/already exists/.test(`${answer}${stderr}`))
    throw new DoublePushError('tag-exists', 'This version already exists on the server.');
  throw explainRemoteError(new GitError(all, code, `${answer}\n${stderr}`));
}

/** What the server says a tag names, and the last commit of a branch. */
async function onServer(
  url: string,
  options: { cwd: string; auth: GitAuth; signal: AbortSignal | undefined },
  name: string,
): Promise<{ tag: string | undefined; refs: ReadonlyMap<string, string> }> {
  const refs = new Map((await listServer(url, options)).map(([oid, ref]) => [ref, oid]));
  return { tag: refs.get(`refs/tags/${name}`), refs };
}

/**
 * Names the last public commit, on the public server then on the private one. It must already be
 * online. A tag that exists stays where it is: the same call only finishes what was interrupted.
 */
export async function createVersion(
  project: Project,
  servers: Servers,
  options: {
    name: string;
    identities?: { private?: Identity | undefined; public?: Identity | undefined } | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<TagResult> {
  const { name, identities, signal } = options;
  const { repo, record, store, privateSide } = project;
  if (parseVersion(name) === undefined)
    throw new DoublePushError('invalid-input', 'This is not a version number.');
  const remote = record.publicRemote;
  if (remote === null) throw new DoublePushError('invalid-input', 'There is no public side.');
  if (record.hold !== null)
    throw new DoublePushError('blocked', 'The online history holds secrets.');

  return withLock(store.lock, async () => {
    await repo.assertReady();
    const head = await repo.head();
    if (head === undefined) throw new DoublePushError('release-unsent', 'Nothing was sent yet.');
    const access = accessTo(servers);
    const existing = await tagOid(repo.git, name);
    if (existing !== undefined && (await commitOf(repo.git, existing)) !== head)
      throw new DoublePushError('tag-exists', 'This version already names another commit.');

    let findings: Finding[] = [];
    const publicSide = await access('public', async (auth): Promise<SideResult> => {
      const url = await publicPushUrl(repo, remote);
      await assertNotLinked(repo, privateSide);
      assertPublicDestination(url, privateSide.url, repo.root);
      const { tag, refs } = await onServer(url, { cwd: repo.root, auth, signal }, name);
      const branch = refs.get(`refs/heads/${await repo.branch()}`);
      const online =
        branch !== undefined &&
        (await repo.presentCommits([branch])).length > 0 &&
        (await isAncestor(repo.git, head, branch));
      if (!online)
        throw new DoublePushError('release-unsent', 'The last public commit is not online.');
      if (tag !== undefined && tag !== existing)
        throw new DoublePushError('tag-exists', 'This version already exists on the server.');

      const oid = existing ?? (await makeTag(repo.git, name, head, identities?.public));
      const guard = await project.guard(signal);
      const known = [...refs.values()];
      const check = await guard.checkOutgoing([{ oid, name: `refs/tags/${name}` }], known);
      if (check.blocking.length > 0) {
        findings = check.blocking;
        return { status: 'blocked', findings };
      }
      if (existing === undefined) await nameTag(repo.git, name, oid);
      // The pre-push hook checks once more, on its own.
      return pushTag(repo.git, [], remote, name, oid, { auth, signal });
    });
    if (publicSide.status === 'blocked')
      return { public: publicSide, private: { status: 'skipped' } };

    let privateResult: SideResult;
    try {
      privateResult = await access('private', (auth) =>
        tagComplete(project, servers, { name, head, identity: identities?.private, auth, signal }),
      );
    } catch (error) {
      privateResult = failure(error);
    }
    return { public: publicSide, private: privateResult };
  });
}

/** The same name, on the private commit that goes with the public one. */
async function tagComplete(
  project: Project,
  servers: Servers,
  options: {
    name: string;
    head: string;
    identity: Identity | undefined;
    auth: GitAuth;
    signal: AbortSignal | undefined;
  },
): Promise<SideResult> {
  const { complete } = project;
  const { name, head, identity, auth, signal } = options;
  await assertCompleteDestination(complete);
  await assertPrivate(servers.visibility);
  let oid = await tagOid(complete.git, name);
  if (oid === undefined) {
    const commit = (await privateCommitFor(project, head)) ?? (await complete.head());
    if (commit === undefined) return { status: 'nothing-to-send' };
    oid = await makeTag(complete.git, name, commit, identity);
    await nameTag(complete.git, name, oid);
  }
  return pushTag(complete.git, NO_REDIRECTION, REMOTE, name, oid, { auth, signal });
}

/** Whether the public server has a tag, and it is the one of this machine. */
export async function isTagOnline(
  project: Project,
  servers: Servers,
  name: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const { repo, record } = project;
  const oid = await tagOid(repo.git, name);
  if (oid === undefined || record.publicRemote === null) return false;
  const url = await publicPushUrl(repo, record.publicRemote);
  return accessTo(servers)('public', async (auth) => {
    const { tag } = await onServer(url, { cwd: repo.root, auth, signal }, name);
    return tag === oid;
  });
}
