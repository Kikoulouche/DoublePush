import { DoublePushError } from '../errors';
import { CompleteRepo } from '../git/completeRepo';
import { PublicRepo } from '../git/publicRepo';
import { Allowances } from '../security/allowances';
import type { DenyList } from '../security/denylist';
import { PublicGuard } from '../security/guard';
import { protect } from '../security/protect';
import { readJson } from '../storage/files';
import { projectStore, type ProjectStore } from '../storage/projectStore';
import { projectRecordSchema, type ProjectRecord } from './record';
import type { SetupContext } from './setup';

/** An added project, with its two repositories. */
export interface Project {
  record: ProjectRecord;
  store: ProjectStore;
  repo: PublicRepo;
  complete: CompleteRepo;
  privateSide: { gitDir: string; url: string };
  /** The hook was missing or had been replaced, and is back. */
  hookRepaired: boolean;
  /** The forbidden list, with what the user and the project added. */
  deny: DenyList;
  guard(signal?: AbortSignal): Promise<PublicGuard>;
}

/** Opens a project, and puts back any protection that another program removed. */
export async function openProject(id: string, context: SetupContext): Promise<Project> {
  const store = projectStore(context.dataDirectory, id);
  const record = await readJson(store.record, projectRecordSchema);
  if (!record) throw new DoublePushError('invalid-input', 'Unknown project.');
  const repo = await PublicRepo.open(record.root);
  const privateSide = { gitDir: store.completeGitDir, url: record.privateUrl };
  const deny = context.deny.with(record.forbidden);
  const { hookRepaired } = await protect({
    repo,
    store,
    deny,
    runner: context.runner,
    language: record.language,
    complete: privateSide,
    hold: record.hold,
  });
  const complete = await CompleteRepo.open({
    source: repo,
    gitDir: store.completeGitDir,
    privateUrl: record.privateUrl,
  });
  return {
    record,
    store,
    repo,
    complete,
    privateSide,
    hookRepaired,
    deny,
    guard: async (signal = context.signal) =>
      PublicGuard.create({
        repo,
        deny,
        allowances: await Allowances.load(store.allowances),
        signal,
      }),
  };
}
