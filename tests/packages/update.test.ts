import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  readlink,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { updateFileName } from '../../src/services/updates';
import { check } from '../helpers/app';
import { createService } from '../helpers/service';
import { startUpdateServer } from '../helpers/updateServer';
import { startInstalled, userFolders } from './installed';

/** Two AppImages built with --updates-from=http://127.0.0.1:47231, for the versions below. */
const [older = '', newer = ''] = (process.env['TEST_UPDATE_FILES'] ?? '').split(':');
const [from, to] = ['0.0.1', '0.0.2'];

/** The application that holds the folder of this user. Chromium writes its number in a link. */
const holder = (data: string): Promise<number | null> =>
  readlink(path.join(data, 'doublepush', 'interface', 'SingletonLock')).then(
    (text) => Number(text.slice(text.lastIndexOf('-') + 1)),
    () => null,
  );

it.runIf(older !== '')(
  'updates a real AppImage, and only with what was published',
  async () => {
    const test = await createService();
    await test.call('app.settings', { welcomed: true, language: 'en' });
    const env = await userFolders(test);
    const file = path.join(test.folder.directory, 'My Apps', 'DoublePush.AppImage');
    await mkdir(path.dirname(file));
    await copyFile(older, file);
    await chmod(file, 0o755);
    const old = await readFile(file);
    const next = await readFile(newer);
    const server = await startUpdateServer(47_231);
    server.releases.push({
      version: to,
      notes: '- Faster\n- <b>Safer</b>',
      files: { [updateFileName('appimage', to)]: next },
    });

    const app = await startInstalled(file, env, test.folder.directory);
    const button = (name: string) => app.page.getByRole('button', { name });
    await button('Settings').click();
    await app.page.getByRole('tab', { name: 'Updates' }).click();
    await button('Look for an update').click();
    await app.page.getByText(`Version ${to} is available`).waitFor();
    await app.page.getByText('<b>Safer</b>').waitFor();
    await check(app.page, 'a version is available');

    // Damaged on the way.
    const damaged = Buffer.from(next);
    damaged.writeUInt8(damaged.readUInt8(5_000_000) ^ 1, 5_000_000);
    server.send = (response) => response.end(damaged);
    await button('Download').click();
    await app.page
      .getByText('The file received is not the one that was published.')
      .first()
      .waitFor();
    expect((await readFile(file)).equals(old)).toBe(true);

    server.send = undefined;
    await button('Download').click();
    await app.page.getByText(`Version ${to} is ready`).waitFor();
    await check(app.page, 'a version is ready');
    expect((await readFile(file)).equals(old)).toBe(true);
    await button('Install and restart').click();
    await app.closed;
    expect((await readFile(file)).equals(next)).toBe(true);
    expect((await stat(file)).mode & 0o777).toBe(0o755);
    expect(await readdir(path.dirname(file))).toEqual(['DoublePush.AppImage']);

    // It starts again by itself.
    const data = env['XDG_DATA_HOME'] ?? '';
    await expect.poll(() => holder(data), { timeout: 15_000 }).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const restarted = (await holder(data)) ?? 0;
    expect(await readlink(`/proc/${restarted}/exe`)).toMatch(/\/doublepush$/);
    process.kill(restarted, 'SIGTERM');
    await expect.poll(() => holder(data), { timeout: 15_000 }).toBeNull();
    const after = await startInstalled(file, env, test.folder.directory);
    expect((await after.call('app.start')).version).toBe(to);
    expect((await after.call('updates.check')).found).toBeNull();
    await after.close();
    const kept = path.join(test.folder.directory, 'config', 'avant-mise-a-jour');
    expect((await readdir(kept)).join()).toContain(from);
  },
  120_000,
);

it.runIf(older !== '')('explains why it does not start without its sandbox', async () => {
  const test = await createService();
  const env = await userFolders(test);
  // What the launcher runs to know whether the system allows the sandbox.
  const programs = path.join(test.folder.directory, 'bin');
  await mkdir(programs);
  await writeFile(path.join(programs, 'unshare'), '#!/bin/sh\nexit 1\n');
  await chmod(path.join(programs, 'unshare'), 0o755);
  const refused = startInstalled(
    older,
    { ...env, PATH: `${programs}:${process.env['PATH'] ?? ''}` },
    test.folder.directory,
    6_000,
  );
  await expect(refused).rejects.toThrow('DoublePush cannot start without its sandbox.');
});
