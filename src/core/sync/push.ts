import { OWN_AUTH, type GitAuth } from '../credentials/auth';
import { DoublePushError } from '../errors';
import { REMOTE, type CompleteRepo } from '../git/completeRepo';
import type { RunGit } from '../git/objects';
import type { PublicRepo } from '../git/publicRepo';
import { explainRemoteError, overNetwork } from '../git/remote';
import { GitError } from '../git/run';
import {
  assertCompleteDestination,
  assertNotLinked,
  assertPublicDestination,
} from '../security/destination';
import type { CheckResult } from '../security/findings';
import type { PublicGuard } from '../security/guard';
import { serverTips } from '../security/prePush';
import { assertPrivate, type VisibilityCheck } from '../security/visibility';

export type PushStatus = 'sent' | 'up-to-date' | 'nothing-to-send';

interface Exchange {
  auth?: GitAuth | undefined;
  signal?: AbortSignal | undefined;
}

/** A redirection could lead to another repository, whose visibility was not checked. */
export const NO_REDIRECTION: readonly string[] = ['-c', 'http.followRedirects=false'];

async function push(
  git: RunGit,
  prefix: readonly string[],
  remote: string,
  oid: string,
  branch: string,
  exchange: Exchange,
): Promise<PushStatus> {
  const args = [
    ...prefix,
    'push',
    '--porcelain',
    '--no-follow-tags',
    '--recurse-submodules=no',
    '--',
    remote,
    // The checked commit itself, not a branch that may have moved since.
    `${oid}:refs/heads/${branch}`,
  ];
  const { code, stdout, stderr } = await overNetwork(git, args, { ...exchange, okCodes: [1] });
  const answer = stdout.toString('utf8');
  if (code !== 0) throw explainRemoteError(new GitError(args, code, `${answer}\n${stderr}`));
  return /^=\t/m.test(answer) ? 'up-to-date' : 'sent';
}

/** Sends the complete repository. Barriers 6 and 7 are checked right before. */
export async function pushComplete(
  options: { complete: CompleteRepo; visibility: VisibilityCheck } & Exchange,
): Promise<PushStatus> {
  const { complete, visibility, auth, signal } = options;
  const oid = await complete.head();
  if (oid === undefined) return 'nothing-to-send';
  await assertCompleteDestination(complete);
  await assertPrivate(visibility);
  return push(complete.git, NO_REDIRECTION, REMOTE, oid, await complete.branch(), { auth, signal });
}

export type PublicPush = { status: PushStatus | 'blocked'; check?: CheckResult };

/** The address the public remote really pushes to. */
export async function publicPushUrl(repo: PublicRepo, remote: string): Promise<string> {
  const { stdout } = await repo.git(['remote', 'get-url', '--push', '--all', '--', remote]);
  const urls = stdout.toString('utf8').trimEnd().split(/\r?\n/);
  if (urls.length !== 1 || urls[0] === undefined)
    throw new DoublePushError('wrong-destination', 'The public remote must have one address.');
  return urls[0];
}

/** Sends the public repository, once every commit to be sent has been checked. */
export async function pushPublic(
  options: {
    repo: PublicRepo;
    guard: PublicGuard;
    remote: string;
    privateSide: { gitDir: string; url: string } | null;
  } & Exchange,
): Promise<PublicPush> {
  const { repo, guard, remote, privateSide, auth = OWN_AUTH, signal } = options;
  const oid = await repo.head();
  if (oid === undefined) return { status: 'nothing-to-send' };
  const branch = await repo.branch();
  const url = await publicPushUrl(repo, remote);
  if (privateSide) {
    await assertNotLinked(repo, privateSide);
    assertPublicDestination(url, privateSide.url, repo.root);
  }

  const known = await serverTips(repo, url, auth);
  const check = await guard.checkOutgoing([{ oid, name: `refs/heads/${branch}` }], known);
  if (check.blocking.length > 0) return { status: 'blocked', check };
  // The pre-push hook checks once more, on its own.
  return { status: await push(repo.git, [], remote, oid, branch, { auth, signal }), check };
}
