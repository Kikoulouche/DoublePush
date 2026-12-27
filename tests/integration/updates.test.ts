import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SettingsFile } from '../../src/app/main/settings';
import { Updater, type UpdaterOptions } from '../../src/app/main/updater';
import { keepBeforeUpgrade } from '../../src/app/main/upgrade';
import type { UpdateView } from '../../src/app/shared/contract';
import type { Settings } from '../../src/app/shared/schema';
import { DoublePushError } from '../../src/core/errors';
import { GITHUB_SOURCE, updateFileName } from '../../src/services/updates';
import { temporaryDirectory } from '../helpers/sandbox';
import { createService } from '../helpers/service';
import { startUpdateServer, type Published, type UpdateServer } from '../helpers/updateServer';

const isLinux = process.platform === 'linux' && process.arch === 'x64';

/** Enough of an AppImage for DoublePush, which only looks at its first bytes. */
const appImage = (text: string): Buffer =>
  Buffer.concat([
    Buffer.from('\x7fELF\x02\x01\x01\x00AI\x02', 'latin1'),
    Buffer.from(text),
    randomBytes(300_000),
  ]);

/** Not compared by the test itself, which would describe each byte. */
const holds = async (file: string, content: Buffer): Promise<boolean> =>
  (await readFile(file)).equals(content);

interface World {
  server: UpdateServer;
  folder: string;
  installed: string;
  old: Buffer;
  downloads: string;
  settings: SettingsFile;
  found: [string, boolean][];
  views: UpdateView[];
  ran: [string, string[]][];
  start: (change?: Partial<UpdaterOptions>) => Updater;
  choose: (updates: Partial<Settings['updates']>) => Promise<unknown>;
  publish: (release: Published) => Buffer;
}

async function createWorld(kind: 'appimage' | 'nsis' = 'appimage'): Promise<World> {
  const folder = await temporaryDirectory();
  const server = await startUpdateServer();
  const apps = path.join(folder, 'my apps');
  await mkdir(apps);
  const installed = path.join(apps, 'DoublePush.AppImage');
  const old = appImage('old');
  await writeFile(installed, old);
  await chmod(installed, 0o755);
  const settings = new SettingsFile(path.join(folder, 'config'));
  const world: World = {
    server,
    folder,
    installed,
    old,
    downloads: path.join(folder, 'data', 'updates'),
    settings,
    found: [],
    views: [],
    ran: [],
    start: (change) =>
      new Updater({
        version: '1.0.0',
        installation: { kind, executable: installed },
        source: server.source,
        directory: world.downloads,
        settings,
        failure: (error) => ({
          code: error instanceof DoublePushError ? error.code : 'unknown',
          message: String(error),
        }),
        onFound: (version, isReady) => {
          world.found.push([version, isReady]);
          return Promise.resolve();
        },
        onChange: (view) => world.views.push(view),
        run: (file, args) => {
          world.ran.push([file, args]);
          return Promise.resolve();
        },
        ...change,
      }),
    choose: (updates) =>
      settings.change((current) => ({ ...current, updates: { ...current.updates, ...updates } })),
    publish: (release) => {
      const content = appImage(release.version);
      server.releases.push({
        files: { [updateFileName(kind, release.version)]: content },
        ...release,
      });
      return content;
    },
  };
  return world;
}

describe('looking for a version', () => {
  it('only offers what is newer, and betas to those who want them', async () => {
    const world = await createWorld();
    const offered = async (change?: Partial<UpdaterOptions>): Promise<string | undefined> =>
      (await world.start(change).check(true)).found?.version;
    expect(await offered()).toBeUndefined();
    for (const version of ['0.9.0', '1.0.0', '1.0.0-beta.9']) world.publish({ version });
    expect(await offered()).toBeUndefined();
    world.publish({ version: '1.2.0-beta.1', prerelease: true });
    world.publish({ version: '1.3.0-beta.1' });
    world.publish({ version: '2.0.0', draft: true });
    expect(await offered()).toBeUndefined();
    world.publish({ version: '1.1.0' });
    world.publish({ version: '1.0.9' });
    expect(await offered()).toBe('1.1.0');
    expect(await offered({ version: '1.1.0-beta.2' })).toBe('1.3.0-beta.1');
    await world.choose({ channel: 'beta' });
    expect(await offered()).toBe('1.3.0-beta.1');
  });

  it('asks nothing when the user said never, and still answers the button', async () => {
    const world = await createWorld();
    world.publish({ version: '1.1.0' });
    await world.choose({ mode: 'never' });
    const updater = world.start();
    await updater.check(false);
    await world.start({ installation: { kind: 'source', executable: '/x' } }).check(false);
    expect(world.server.asked).toEqual([]);
    expect((await updater.check(true)).found?.version).toBe('1.1.0');
    expect(world.found).toEqual([]);
  });

  it('tells once, and never about a version that is ignored', async () => {
    const world = await createWorld();
    world.publish({ version: '1.1.0', notes: 'Faster.' });
    const updater = world.start();
    const view = await updater.check(false);
    expect(view.found).toMatchObject({ notes: 'Faster.', state: 'found', byHand: !isLinux });
    await updater.check(false);
    expect(world.found).toEqual([['1.1.0', false]]);
    await updater.ignore(true);
    const next = world.start();
    expect((await next.check(false)).found?.ignored).toBe(true);
    expect(world.found).toHaveLength(1);
    world.publish({ version: '1.2.0' });
    expect((await next.check(false)).found).toMatchObject({ version: '1.2.0', ignored: false });
    expect(world.found).toHaveLength(2);
  });

  it('says what went wrong, and tries again', async () => {
    const world = await createWorld();
    const answer = await world
      .start({ source: { ...world.server.source, api: 'http://127.0.0.1:9' } })
      .check(true);
    expect(answer.failure?.code).toBe('server-unreachable');
    expect(answer.found).toBeNull();
  });

  it('only ever talks to GitHub, over HTTPS', () => {
    expect(GITHUB_SOURCE.allowInsecure).toBe(false);
    for (const address of [GITHUB_SOURCE.api, GITHUB_SOURCE.files])
      expect(address).toMatch(/^https:\/\/(api\.)?github\.com\//);
    const isExpected = (host: string): boolean => GITHUB_SOURCE.hosts.test(host);
    expect(isExpected('release-assets.githubusercontent.com')).toBe(true);
    for (const host of ['githubusercontent.com.evil.org', 'evil-github.com', 'a.b.evil.org'])
      expect(isExpected(host)).toBe(false);
  });

  it('leaves the files of a package manager alone', async () => {
    const world = await createWorld();
    world.publish({ version: '1.1.0' });
    await world.choose({ mode: 'automatic' });
    for (const kind of ['deb', 'rpm', 'pacman', 'aur', 'portable'] as const) {
      const updater = world.start({ installation: { kind, executable: world.installed } });
      expect((await updater.check(false)).found).toMatchObject({ byHand: true, state: 'found' });
      await expect(updater.download()).rejects.toMatchObject({ code: 'invalid-input' });
    }
    expect(world.server.asked.filter((item) => item !== '/releases')).toEqual([]);
  });
});

describe.runIf(isLinux)('replacing an AppImage', () => {
  it('downloads by itself, and changes the file only when the application closes', async () => {
    const world = await createWorld();
    const next = world.publish({ version: '1.1.0' });
    await world.choose({ mode: 'automatic' });
    const updater = world.start();
    expect((await updater.check(false)).found?.state).toBe('ready');
    expect(world.found).toEqual([['1.1.0', true]]);
    expect(await holds(world.installed, world.old)).toBe(true);
    expect((await stat(world.downloads)).mode & 0o777).toBe(0o700);
    // Closed without installing, for instance when the computer stops: it still waits.
    const after = world.start();
    expect((await after.view()).found?.state).toBe('ready');
    expect(await after.install(false)).toBe(false);
    expect(await holds(world.installed, next)).toBe(true);
    expect((await stat(world.installed)).mode & 0o777).toBe(0o755);
    expect(await readdir(path.dirname(world.installed))).toEqual(['DoublePush.AppImage']);
    // The new version has nothing left to do.
    const updated = world.start({ version: '1.1.0' });
    expect((await updated.view()).found).toBeNull();
    await expect(stat(world.downloads)).rejects.toThrow('ENOENT');
  });

  it('refuses what is not what was published', async () => {
    const world = await createWorld();
    const content = world.publish({ version: '1.1.0' });
    const updater = world.start();
    await updater.check(true);
    const changed = Buffer.from(content);
    changed[1000] = (changed[1000] ?? 0) ^ 1;
    const answers: [string, UpdateServer['send'], string][] = [
      ['changed', (response) => response.end(changed), 'update-corrupt'],
      ['shorter', (response) => response.end(content.subarray(0, 5000)), 'update-corrupt'],
      [
        'endless',
        (response) => {
          const more = (): void => {
            while (!response.destroyed && response.write(content));
          };
          response.on('drain', more);
          more();
        },
        'update-corrupt',
      ],
      [
        'cut',
        (response) => {
          response.setHeader('Content-Length', content.length).write(content.subarray(0, 5000));
          setTimeout(() => response.destroy(), 50);
        },
        'server-unreachable',
      ],
      ['refused', (response) => response.writeHead(503).end(), 'server-error'],
    ];
    for (const [name, send, code] of answers) {
      world.server.send = send;
      await expect(updater.download(), name).rejects.toMatchObject({ code });
      expect(updater.isReady, name).toBe(false);
      await expect(stat(world.downloads), name).rejects.toThrow('ENOENT');
    }
    world.server.send = undefined;
    world.server.redirect = 'http://localhost/elsewhere';
    await expect(updater.download()).rejects.toMatchObject({ code: 'server-error' });
    await updater.install(true);
    expect(await holds(world.installed, world.old)).toBe(true);
    world.server.redirect = undefined;
    expect((await updater.download()).found?.state).toBe('ready');
  });

  it('asks the user to do it when nothing can prove the file', async () => {
    const world = await createWorld();
    world.publish({ version: '1.1.0', digest: null });
    expect((await world.start().check(true)).found?.byHand).toBe(true);
    world.publish({ version: '1.2.0', files: {} });
    expect((await world.start().check(true)).found).toMatchObject({
      version: '1.2.0',
      byHand: true,
    });
  });

  it('checks the file again before it replaces anything', async () => {
    const world = await createWorld();
    world.publish({ version: '1.1.0' });
    const updater = world.start();
    await updater.check(true);
    await updater.download();
    await writeFile(path.join(world.downloads, 'version'), appImage('someone else'));
    await updater.install(false);
    expect(await holds(world.installed, world.old)).toBe(true);
    expect(await readdir(path.dirname(world.installed))).toEqual(['DoublePush.AppImage']);
    // The next start says it, and does not try again by itself.
    const after = await world.start().view();
    expect(after.failure?.code).toBe('update-failed');
    expect(after.found?.state).toBe('found');
  });

  it('starts from the old version after a cut, and cleans up', async () => {
    const world = await createWorld();
    const left = `${world.installed}.0123456789ab.doublepush-update`;
    await writeFile(left, 'half of a file');
    await mkdir(world.downloads, { recursive: true });
    await writeFile(path.join(world.downloads, 'version'), 'half of a file');
    const updater = world.start();
    expect((await updater.view()).found).toBeNull();
    await expect(stat(left)).rejects.toThrow('ENOENT');
    await expect(stat(world.downloads)).rejects.toThrow('ENOENT');
    expect(await holds(world.installed, world.old)).toBe(true);
  });

  it('never replaces a file that is not an AppImage', async () => {
    const world = await createWorld();
    await writeFile(world.installed, '#!/bin/sh\n');
    world.publish({ version: '1.1.0' });
    const updater = world.start();
    await updater.check(true);
    await updater.download();
    await updater.install(false);
    expect(await readFile(world.installed, 'utf8')).toBe('#!/bin/sh\n');
  });

  it('stops a download, and drops what waits', async () => {
    const world = await createWorld();
    const content = world.publish({ version: '1.1.0' });
    const updater = world.start();
    await updater.check(true);
    world.server.send = (response) => {
      response.setHeader('Content-Length', content.length).write(content.subarray(0, 100_000));
    };
    const download = updater.download();
    await expect.poll(() => world.views.at(-1)?.found?.progress ?? 0).toBeGreaterThan(0.2);
    await updater.cancel();
    expect((await download).found?.state).toBe('found');
    world.server.send = undefined;
    await updater.download();
    expect(updater.isReady).toBe(true);
    await updater.ignore(true);
    expect(updater.isReady).toBe(false);
    await expect(stat(world.downloads)).rejects.toThrow('ENOENT');
  });

  it('cannot update by itself in a folder it may not write to', async () => {
    const world = await createWorld();
    world.publish({ version: '1.1.0' });
    await chmod(path.dirname(world.installed), 0o555);
    const view = await world.start().check(true);
    await chmod(path.dirname(world.installed), 0o755);
    if (process.getuid?.() !== 0) expect(view.found?.byHand).toBe(true);
  });
});

it.runIf(process.arch === 'x64')('hands over to the Windows installer once closed', async () => {
  const world = await createWorld('nsis');
  const content = world.publish({ version: '1.1.0' });
  const updater = world.start();
  await updater.check(true);
  await updater.download();
  expect(world.ran).toEqual([]);
  expect(await updater.install(true)).toBe(true);
  const [file = '', args] = world.ran[0] ?? [];
  expect(args).toEqual(['--updated', '/S', '--force-run']);
  expect(file.endsWith('.exe')).toBe(true);
  expect(await holds(file, content)).toBe(true);
  // Still the old version at the next start: the installer did not succeed.
  expect((await world.start().view()).failure?.code).toBe('update-failed');
  // A file changed in between is never started.
  const other = world.start();
  await other.check(true);
  await other.download();
  await writeFile(path.join(world.downloads, 'version'), 'something else');
  expect(await other.install(true)).toBe(false);
  expect(world.ran).toHaveLength(1);
});

it('answers the page, and never restarts in the middle of an operation', async () => {
  const test = await createService();
  const server = await startUpdateServer();
  server.releases.push({ version: '0.1.0', notes: 'First.' });
  test.updates = server.source;
  test.installation = { kind: 'deb', executable: '/opt/DoublePush/doublepush' };
  test.restart();
  expect((await test.call('updates.state')).found).toBeNull();
  expect((await test.call('updates.check')).found).toMatchObject({
    version: '0.1.0',
    byHand: true,
  });
  await test.call('updates.page');
  expect(test.opened.at(-1)).toBe('https://github.com/Kikoulouche/DoublePush/releases/tag/v0.1.0');
  expect((await test.fails('updates.restart')).code).toBe('invalid-input');
  expect((await test.call('updates.ignore', { ignored: true })).updates.ignored).toBe('0.1.0');
  test.world.focused = false;
  await test.service.updater.check(false);
  expect(test.world.notified).toEqual([]);
  await test.call('updates.ignore', { ignored: false });
  await test.service.updater.check(false);
  expect(test.world.notified).toEqual([['DoublePush', 'Version 0.1.0 is available.']]);
  expect(test.world.restarts).toBe(0);
});

it('keeps the settings as they were before another version', async () => {
  const folder = await temporaryDirectory();
  const configDirectory = path.join(folder, 'config');
  const dataDirectory = path.join(folder, 'data');
  const start = (version: string): Promise<void> =>
    keepBeforeUpgrade({ configDirectory, dataDirectory, version });
  const kept = path.join(configDirectory, 'avant-mise-a-jour');
  await start('1.0.0');
  await expect(readdir(kept)).rejects.toThrow('ENOENT');
  await writeFile(path.join(configDirectory, 'reglages.json'), 'mine');
  await writeFile(path.join(configDirectory, 'jetons.json'), 'secret');
  await mkdir(path.join(dataDirectory, 'projets', 'one'), { recursive: true });
  await writeFile(path.join(dataDirectory, 'projets', 'one', 'project.json'), 'a project');
  await start('1.0.0');
  await expect(readdir(kept)).rejects.toThrow('ENOENT');
  await start('1.1.0');
  const [name = ''] = await readdir(kept);
  expect(name).toMatch(/ 1\.0\.0$/);
  const copy = path.join(kept, name);
  expect((await readdir(copy)).sort()).toEqual(['projets', 'reglages.json']);
  expect(await readFile(path.join(copy, 'projets', 'one', 'project.json'), 'utf8')).toBe(
    'a project',
  );
  if (process.platform !== 'win32') expect((await stat(copy)).mode & 0o777).toBe(0o700);
  for (let turn = 2; turn < 9; turn += 1) await start(`1.${turn}.0`);
  const left = await readdir(kept);
  expect(left).toHaveLength(5);
  expect(left.sort()[0]).toMatch(/ 1\.3\.0$/);
});
