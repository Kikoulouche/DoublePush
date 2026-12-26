import { expect } from 'vitest';
import type { Project } from '../../src/core/projects/project';
import { addProject, type SetupResult } from '../../src/core/projects/setup';
import { pushComplete, pushPublic } from '../../src/core/sync/push';
import { recordComplete, recordPublic } from '../../src/core/sync/record';
import type { Folder } from './folder';
import { allObjects, filesOf } from './sandbox';
import { FAKE } from './secrets';

/** A whole send, then the proof that nothing private went public. */
export async function send(folder: Folder, project: Project): Promise<void> {
  const { repo, complete, privateSide, record } = project;
  const message = 'Sent';
  const publicSide = await recordPublic({ repo, guard: await project.guard(), message });
  expect(publicSide.check.blocking).toEqual([]);
  const { exclusions } = record;
  const saved = await recordComplete({ complete, source: repo, exclusions, message });
  expect(saved.skipped).toEqual([]);
  expect(await pushComplete({ complete, visibility: () => Promise.resolve('private') })).toBe(
    'sent',
  );
  const remote = record.publicRemote ?? '';
  const sent = await pushPublic({ repo, guard: await project.guard(), remote, privateSide });
  expect(sent.status).toBe('sent');
  expect(await filesOf(folder.privateServer)).toContain('.env');
  expect(await filesOf(folder.publicServer)).not.toContain('.env');
  expect((await allObjects(folder.publicServer)).includes(FAKE.envValue)).toBe(false);
  expect((await allObjects(folder.project)).includes(FAKE.envValue)).toBe(false);
}

export const add = async (
  folder: Folder,
  extra = {},
  remote?: string | null,
): Promise<SetupResult> =>
  addProject(await folder.analyze(remote), { ...folder.choices, ...extra }, folder.context);
