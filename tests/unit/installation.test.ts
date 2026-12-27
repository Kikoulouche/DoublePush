import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findInstallation, leaveAppImage } from '../../src/platform/installation';
import { temporaryDirectory } from '../helpers/sandbox';

const MOUNT = '/tmp/.mount_Double123';

describe.skipIf(process.platform === 'win32')('inside an AppImage', () => {
  it('gives the programs it starts the variables the user had', () => {
    const env = {
      APPDIR: MOUNT,
      APPIMAGE: '/home/me/Apps/DoublePush.AppImage',
      ARGV0: './DoublePush.AppImage',
      OWD: '/home/me',
      PATH: `${MOUNT}:${MOUNT}/usr/sbin:/usr/local/bin:/usr/bin`,
      LD_LIBRARY_PATH: `${MOUNT}/usr/lib`,
      XDG_DATA_DIRS: `${MOUNT}/usr/share/:/usr/share/gnome:/usr/share/`,
      GSETTINGS_SCHEMA_DIR: `${MOUNT}/usr/share/glib-2.0/schemas:/opt/schemas`,
      HOME: '/home/me',
    };
    expect(leaveAppImage(env, `${MOUNT}/doublepush`)).toBe('/home/me/Apps/DoublePush.AppImage');
    expect(env).toEqual({
      PATH: '/usr/local/bin:/usr/bin',
      XDG_DATA_DIRS: '/usr/share/gnome:/usr/share/',
      GSETTINGS_SCHEMA_DIR: '/opt/schemas',
      HOME: '/home/me',
    });
  });

  it('never takes the AppImage it was started from for itself', () => {
    const env = { APPDIR: '/tmp/.mount_Other', APPIMAGE: '/home/me/Other.AppImage', PATH: '/bin' };
    const before = { ...env };
    expect(leaveAppImage(env, '/opt/DoublePush/doublepush')).toBeUndefined();
    expect(env).toEqual(before);
    expect(
      leaveAppImage({ APPIMAGE: '/x.AppImage' }, '/opt/DoublePush/doublepush'),
    ).toBeUndefined();
  });
});

it('tells how it was installed', async () => {
  const folder = await temporaryDirectory();
  const program = path.join(folder, 'doublepush');
  const found = (platform: NodeJS.Platform, appImage?: string) =>
    findInstallation({ isPackaged: true, appImage, program, platform });
  expect(findInstallation({ isPackaged: false, appImage: undefined, program }).kind).toBe('source');
  expect(found('linux', '/apps/D.AppImage')).toEqual({
    kind: 'appimage',
    executable: '/apps/D.AppImage',
  });
  expect(found('linux').kind).toBe('portable');
  await mkdir(path.join(folder, 'resources'));
  for (const type of ['deb', 'rpm', 'pacman', 'aur']) {
    await writeFile(path.join(folder, 'resources', 'package-type'), `${type}\n`);
    expect(found('linux')).toEqual({ kind: type, executable: program });
  }
  await writeFile(path.join(folder, 'resources', 'package-type'), 'anything');
  expect(found('linux').kind).toBe('portable');
  expect(found('win32').kind).toBe('portable');
  await writeFile(path.join(folder, 'Uninstall DoublePush.exe'), '');
  expect(found('win32').kind).toBe('nsis');
});
