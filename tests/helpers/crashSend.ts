import { expect } from 'vitest';
import { openProject } from '../../src/core/projects/project';
import { addProject } from '../../src/core/projects/setup';
import { sendAll } from '../../src/core/sync/send';
import { bundleChild, runChild } from './crash';
import { createClean, type Folder } from './folder';
import { plainServers } from './plainServers';
import { allObjects, okGit } from './sandbox';
import { FAKE } from './secrets';

async function ready(): Promise<{ folder: Folder; id: string }> {
  const folder = await createClean();
  const { record } = await addProject(await folder.analyze(), folder.choices, folder.context);
  await folder.write('src/new.js', 'export const added = true;\n');
  await folder.write('.env', `API_SECRET=${FAKE.envValue}\nADDED=1\n`);
  return { folder, id: record.id };
}

/** Kills a send before one action in nine, from the given one, then sends again. */
export async function crashSending(from: number): Promise<void> {
  const first = await ready();
  const script = await bundleChild(first.folder.directory);
  const total = (await runChild(script, first.folder, 'applying', 0, { send: first.id })) ?? 0;
  expect(total).toBeGreaterThan(20);

  const points = Array.from(
    { length: Math.ceil((total - from + 1) / 9) },
    (_, index) => index * 9 + from,
  );
  const worker = async (): Promise<void> => {
    for (let n = points.shift(); n !== undefined; n = points.shift()) {
      const { folder, id } = await ready();
      const files = async (): Promise<Record<string, string>> =>
        Object.fromEntries(
          Object.entries(await folder.snapshot()).filter(([name]) => !name.startsWith('.git')),
        );
      const before = await files();
      expect(await runChild(script, folder, 'applying', n, { send: id })).toBeUndefined();

      // Restart, and send again.
      const project = await openProject(id, folder.context);
      const result = await sendAll(project, plainServers, { message: 'After' });
      for (const side of [result.private, result.public])
        expect(['sent', 'up-to-date'], `action ${n}: ${JSON.stringify(side)}`).toContain(
          side.status,
        );
      expect(await files()).toEqual(before);
      const content = (server: string, file: string): Promise<string> =>
        okGit(server, 'cat-file', 'blob', `main:${file}`);
      expect(await content(folder.privateServer, '.env')).toContain('ADDED=1');
      expect(await content(folder.privateServer, 'src/new.js')).toContain('added');
      expect(await content(folder.publicServer, 'src/new.js')).toContain('added');
      expect((await allObjects(folder.publicServer)).includes(FAKE.envValue)).toBe(false);
      expect((await allObjects(folder.project)).includes(FAKE.envValue)).toBe(false);
      await folder.git('fsck', '--strict');
      await okGit(project.complete.gitDir, 'fsck', '--strict');
      // No commit was made twice.
      for (const server of [folder.privateServer, folder.publicServer])
        expect((await okGit(server, 'log', '--format=%s', 'main')).split('\n')).toHaveLength(3);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}
