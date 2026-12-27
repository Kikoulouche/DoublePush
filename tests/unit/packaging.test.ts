import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { updateFileName } from '../../src/services/updates';

const read = (file: string): Promise<string> =>
  readFile(new URL(`../../${file}`, import.meta.url), 'utf8');

/** The name given to a kind of package in electron-builder.yml. */
const nameIn = (configuration: string, section: string, extension: string): string => {
  const at = configuration.indexOf(`\n${section}:\n`);
  const name = /artifactName: (\S+)/.exec(configuration.slice(at))?.[1] ?? '';
  return name.replace('${version}', '1.2.0-beta.1').replace('${ext}', extension);
};

describe('the packages', () => {
  it('have the names the application looks for', async () => {
    const configuration = await read('electron-builder.yml');
    expect(nameIn(configuration, 'appImage', 'AppImage')).toBe(
      updateFileName('appimage', '1.2.0-beta.1'),
    );
    expect(nameIn(configuration, 'nsis', 'exe')).toBe(updateFileName('nsis', '1.2.0-beta.1'));
    const page = await read('src/app/renderer/pages/updates.tsx');
    for (const [section, extension] of [
      ['deb', 'deb'],
      ['rpm', 'rpm'],
      ['pacman', 'pacman'],
    ] as const) {
      const name = nameIn(configuration, section, extension);
      expect(page).toContain(name.replace('1.2.0-beta.1', '${version}'));
    }
  });

  it('keep the locks of Electron closed, and never turn the sandbox off', async () => {
    const configuration = await read('electron-builder.yml');
    for (const lock of [
      'runAsNode: false',
      'enableNodeOptionsEnvironmentVariable: false',
      'enableNodeCliInspectArguments: false',
      'onlyLoadAppFromAsar: true',
      'deleteAppDataOnUninstall: false',
      'publish: null',
    ])
      expect(configuration).toContain(lock);
    const all = [
      configuration,
      await read('packaging/linux/doublepush.desktop'),
      await read('packaging/aur/doublepush/PKGBUILD'),
      await read('packaging/aur/doublepush-bin/PKGBUILD'),
    ];
    for (const text of all) expect(text).not.toContain('no-sandbox');
  });
});
