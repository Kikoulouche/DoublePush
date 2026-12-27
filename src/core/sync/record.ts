import { copyFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { DoublePushError } from '../errors';
import {
  identityOptions,
  type CompleteRepo,
  type Identity,
  type StageResult,
} from '../git/completeRepo';
import { LOAD_ANY_NAME } from '../git/merge';
import type { PublicRepo } from '../git/publicRepo';
import { joinNul } from '../git/run';
import type { CheckResult } from '../security/findings';
import type { PublicGuard } from '../security/guard';
import { isMissing } from '../storage/files';

export interface PublicRecord {
  status: 'committed' | 'nothing-new' | 'blocked';
  check: CheckResult;
  /** The new commit, when there is one. */
  commit?: string;
}

/** Puts the index back if the operation does not end with a commit. */
async function withIndexBackup<T>(
  repo: PublicRepo,
  operation: () => Promise<{ keep: boolean; result: T }>,
): Promise<T> {
  const index = await repo.gitPath('index');
  const backup = `${index}.doublepush-${randomUUID()}`;
  let existed = true;
  try {
    await copyFile(index, backup);
  } catch (error) {
    if (!isMissing(error)) throw error;
    existed = false;
  }
  let keep = false;
  try {
    const outcome = await operation();
    keep = outcome.keep;
    return outcome.result;
  } finally {
    if (!keep) {
      if (existed) await copyFile(backup, index);
      else await rm(index, { force: true });
    }
    await rm(backup, { force: true });
  }
}

/** Commits every change on the public side, unless a barrier objects. */
export async function recordPublic(options: {
  repo: PublicRepo;
  guard: PublicGuard;
  message: string;
  identity?: Identity | undefined;
}): Promise<PublicRecord> {
  const { repo, guard, message, identity } = options;
  if (message.trim() === '') throw new DoublePushError('invalid-input', 'Empty message.');
  await repo.assertReady();

  // First check: nothing suspicious may even enter the object database of .git.
  const before = await guard.checkBeforeCommit(message);
  if (before.blocking.length > 0) return { status: 'blocked', check: before };
  const changes = await repo.changes();
  if (changes.length === 0) return { status: 'nothing-new', check: before };

  return withIndexBackup<PublicRecord>(repo, async () => {
    const added = changes.filter((change) => change.kind === 'untracked').map(({ path }) => path);
    await repo.git([...LOAD_ANY_NAME, 'add', '-u']);
    if (added.length > 0)
      await repo.git(
        [
          ...LOAD_ANY_NAME,
          '--literal-pathspecs',
          'add',
          '--pathspec-from-file=-',
          '--pathspec-file-nul',
        ],
        { input: joinNul(added) },
      );

    // Second check: a file may have changed in between. This one sees what will be committed.
    const staged = await guard.checkStaged();
    if (staged.blocking.length > 0)
      return { keep: false, result: { status: 'blocked', check: staged } };
    const diff = await repo.git(['diff', '--cached', '--quiet', '--no-ext-diff'], { okCodes: [1] });
    // Only line endings or dates differed.
    if (diff.code === 0) return { keep: true, result: { status: 'nothing-new', check: staged } };

    await repo.git([...identityOptions(identity), 'commit', '--quiet', '--file=-'], {
      input: message,
    });
    const commit = await repo.head();
    return {
      keep: true,
      result: { status: 'committed', check: staged, ...(commit === undefined ? {} : { commit }) },
    };
  });
}

export interface CompleteRecord extends StageResult {
  status: 'committed' | 'nothing-new';
  commit?: string;
}

/** Commits the whole project on the private side. Never depends on the public checks. */
export async function recordComplete(options: {
  complete: CompleteRepo;
  source: PublicRepo;
  exclusions: readonly string[];
  message: string;
  identity?: Identity | undefined;
}): Promise<CompleteRecord> {
  const { complete, source, exclusions, message, identity } = options;
  const staged = await complete.stage(source, exclusions);
  const publicCommit = await source.head();
  const commit = await complete.commit({ message, publicCommit, identity });
  return commit === undefined
    ? { ...staged, status: 'nothing-new' }
    : { ...staged, status: 'committed', commit };
}
