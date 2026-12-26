import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import type { CompleteRepo } from '../git/completeRepo';
import type { PublicRepo } from '../git/publicRepo';
import { repositoryIdentity } from '../git/url';
import { isMissing } from '../storage/files';

const real = async (file: string): Promise<string> => {
  try {
    return await realpath(file);
  } catch (error) {
    if (isMissing(error)) return path.resolve(file);
    throw error;
  }
};

/** Barrier 6, private side: the complete repository talks to one address, and no other. */
export async function assertCompleteDestination(repo: CompleteRepo): Promise<void> {
  const { privateUrl } = repo;
  // Git may rewrite an address ("insteadOf"). What counts is the one it would really use.
  const effective = await repo.remoteUrls();
  if (effective.length === 0 || effective.some((url) => url !== privateUrl))
    throw new DoublePushError(
      'wrong-destination',
      'The complete repository is not configured for its private server only.',
    );
}

/** Barrier 6, public side: nothing may connect .git to the complete repository. */
export async function assertNotLinked(
  repo: PublicRepo,
  privateSide: { gitDir: string; url: string },
): Promise<void> {
  const refuse = (message: string): never => {
    throw new DoublePushError('repositories-linked', message);
  };
  const completeDir = await real(privateSide.gitDir);
  const common = await repo.commonDirectory();
  if (common === completeDir) refuse('.git is the complete repository.');

  const forbidden = new Set([
    repositoryIdentity(privateSide.url, repo.root),
    repositoryIdentity(completeDir, repo.root),
    repositoryIdentity(privateSide.gitDir, repo.root),
  ]);
  for (const { name, url } of await repo.remoteUrls())
    if (forbidden.has(repositoryIdentity(url, repo.root)))
      refuse(`The remote "${name}" of the public repository leads to the private one.`);

  // Objects borrowed from another repository could be private ones.
  const objects = path.join(common, 'objects');
  let alternates = '';
  try {
    alternates = await readFile(path.join(objects, 'info', 'alternates'), 'utf8');
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  for (const line of alternates.split(/\r?\n/)) {
    if (line === '' || line.startsWith('#')) continue;
    const target = await real(path.resolve(objects, line));
    if (!path.relative(completeDir, target).startsWith('..'))
      refuse('.git borrows objects from the complete repository.');
  }
}

/** The public side must not send to the private server either. */
export function assertPublicDestination(url: string, privateUrl: string, base: string): void {
  if (repositoryIdentity(url, base) === repositoryIdentity(privateUrl, base))
    throw new DoublePushError(
      'wrong-destination',
      'The public repository cannot be sent to the private server.',
    );
}
