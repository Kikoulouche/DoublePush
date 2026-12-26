import { createHash } from 'node:crypto';
import { DoublePushError } from '../errors';
import { withoutCredentials, isShareableUrl } from '../git/url';
import { readJson, writeInProject, writeJson } from '../storage/files';
import { withLock } from '../storage/lock';
import { projectStore } from '../storage/projectStore';
import { publicPushUrl } from '../sync/push';
import { PublicRepo } from '../git/publicRepo';
import { PROJECT_FILE, projectFileSchema } from './projectFile';
import { projectRecordSchema, type ProjectRecord } from './record';

/** Changes the settings of a project, and the file that carries them to other machines. */
export async function updateProject(
  dataDirectory: string,
  id: string,
  change: Partial<Pick<ProjectRecord, 'name' | 'exclusions' | 'forbidden' | 'language'>>,
): Promise<ProjectRecord> {
  const store = projectStore(dataDirectory, id);
  return withLock(store.lock, async () => {
    const record = await readJson(store.record, projectRecordSchema);
    if (!record) throw new DoublePushError('invalid-input', 'Unknown project.');
    const next = { ...record, ...change };
    const repo = await PublicRepo.open(record.root);
    const url =
      record.publicRemote === null
        ? undefined
        : withoutCredentials(await publicPushUrl(repo, record.publicRemote));
    const parsed = projectFileSchema.safeParse({
      version: 1,
      name: next.name,
      publicUrl: url !== undefined && isShareableUrl(url) ? url : null,
      branch: next.branch,
      exclusions: next.exclusions,
      forbidden: next.forbidden,
    });
    if (!parsed.success)
      throw new DoublePushError(
        'invalid-input',
        'Invalid name, branch, exclusions or forbidden names.',
      );

    const text = JSON.stringify(parsed.data, null, 2) + '\n';
    const after = createHash('sha256').update(text).digest('hex');
    next.undo = { ...record.undo, projectFile: { ...record.undo.projectFile, after } };
    await writeInProject(record.root, PROJECT_FILE, text, 0o600);
    await writeJson(store.record, projectRecordSchema.parse(next));
    return next;
  });
}
