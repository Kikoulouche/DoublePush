import { expect, it } from 'vitest';
import { openProject } from '../../src/core/projects/project';
import { addProject } from '../../src/core/projects/setup';
import { createVersion } from '../../src/core/release/versions';
import { sendAll } from '../../src/core/sync/send';
import { bundleChild, runChild } from '../helpers/crash';
import { createClean, type Folder } from '../helpers/folder';
import { plainServers } from '../helpers/plainServers';
import { okGit } from '../helpers/sandbox';

async function ready(): Promise<{ folder: Folder; id: string }> {
  const folder = await createClean();
  const { record } = await addProject(await folder.analyze(), folder.choices, folder.context);
  const project = await openProject(record.id, folder.context);
  await sendAll(project, plainServers, { message: 'Online' });
  return { folder, id: record.id };
}

it('finishes a version that was interrupted, without ever moving it', async () => {
  const first = await ready();
  const script = await bundleChild(first.folder.directory);
  const total = (await runChild(script, first.folder, 'applying', 0, { version: first.id })) ?? 0;
  expect(total).toBeGreaterThan(20);
  const points = Array.from({ length: Math.ceil(total / 3) }, (_, index) => index * 3 + 1);
  const worker = async (): Promise<void> => {
    for (let n = points.shift(); n !== undefined; n = points.shift()) {
      const { folder, id } = await ready();
      expect(await runChild(script, folder, 'applying', n, { version: id })).toBeUndefined();
      const tagOn = (server: string): Promise<string> =>
        okGit(server, 'for-each-ref', '--format=%(objectname)', 'refs/tags');
      const online = await tagOn(folder.publicServer);
      const project = await openProject(id, folder.context);
      const made = await createVersion(project, plainServers, { name: 'v1.0.0' });
      for (const side of [made.public, made.private])
        expect(['sent', 'up-to-date'], `action ${n}`).toContain(side.status);
      if (online !== '') expect(await tagOn(folder.publicServer), `action ${n}`).toBe(online);
      for (const server of [folder.publicServer, folder.privateServer])
        expect(await okGit(server, 'rev-parse', 'v1.0.0^{commit}')).toBe(
          await okGit(server, 'rev-parse', 'main'),
        );
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
});
