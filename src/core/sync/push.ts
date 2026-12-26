import { DoublePushError } from '../errors';
import { REMOTE, type CompleteRepo } from '../git/completeRepo';
import type { RunGit } from '../git/objects';
import type { PublicRepo } from '../git/publicRepo';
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

async function push(
  git: RunGit,
  prefix: readonly string[],
  remote: string,
  oid: string,
  branch: string,
  signal: AbortSignal | undefined,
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
  const { code, stdout, stderr } = await git(args, { signal, okCodes: [1] });
  const answer = stdout.toString('utf8');
  if (code !== 0) {
    if (/^!\t.*\((non-fast-forward|fetch first)\)/m.test(answer))
      throw new DoublePushError('not-fast-forward', 'The server has newer commits.');
    throw new GitError(args, code, `${stderr}\n${answer}`);
  }
  return /^=\t/m.test(answer) ? 'up-to-date' : 'sent';
}

/** Sends the complete repository. Barriers 6 and 7 are checked right before. */
export async function pushComplete(options: {
  complete: CompleteRepo;
  visibility: VisibilityCheck;
  signal?: AbortSignal | undefined;
}): Promise<PushStatus> {
  const { complete, visibility, signal } = options;
  const oid = await complete.head();
  if (oid === undefined) return 'nothing-to-send';
  await assertCompleteDestination(complete);
  await assertPrivate(visibility);
  // A redirection could lead to another repository, whose visibility was not checked.
  const prefix = ['-c', 'http.followRedirects=false'];
  return push(complete.git, prefix, REMOTE, oid, await complete.branch(), signal);
}

export type PublicPush = { status: PushStatus | 'blocked'; check?: CheckResult };

/** Sends the public repository, once every commit to be sent has been checked. */
export async function pushPublic(options: {
  repo: PublicRepo;
  guard: PublicGuard;
  remote: string;
  privateSide: { gitDir: string; url: string } | null;
  signal?: AbortSignal | undefined;
}): Promise<PublicPush> {
  const { repo, guard, remote, privateSide, signal } = options;
  const oid = await repo.head();
  if (oid === undefined) return { status: 'nothing-to-send' };
  const branch = await repo.branch();

  const { stdout } = await repo.git(['remote', 'get-url', '--push', '--all', '--', remote]);
  const urls = stdout.toString('utf8').trimEnd().split(/\r?\n/);
  const [url] = urls;
  if (url === undefined || urls.length > 1)
    throw new DoublePushError('wrong-destination', 'The public remote must have one address.');
  if (privateSide) {
    await assertNotLinked(repo, privateSide);
    assertPublicDestination(url, privateSide.url, repo.root);
  }

  const known = await serverTips(repo, url);
  const check = await guard.checkOutgoing([{ oid, name: `refs/heads/${branch}` }], known);
  if (check.blocking.length > 0) return { status: 'blocked', check };
  // The pre-push hook checks once more, on its own.
  return { status: await push(repo.git, [], remote, oid, branch, signal), check };
}
