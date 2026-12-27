import { mkdir, readdir, realpath, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportProfile } from '../../src/app/shared/schema';
import { DEFAULTS } from '../../src/app/shared/settings';
import { builtIn } from '../../src/app/shared/theme';
import { exists } from '../../src/core/projects/copy';
import { removeOldBackups } from '../../src/core/storage/backups';
import { createMixed } from '../helpers/folder';
import { okGit } from '../helpers/sandbox';
import { createService, type TestService } from '../helpers/service';

const author = async (folder: string): Promise<string> =>
  (await okGit(folder, 'log', '-1', '--format=%an <%ae>', 'main')).trim();
const person = (name: string): { name: string; email: string } => ({
  name,
  email: `${name.toLowerCase()}@example.invalid`,
});

describe('the author of the versions', () => {
  it('can differ for each account, then for one project', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.call('app.settings', { identity: person('Everywhere') });
    await test.call('accounts.identity', {
      id: test.accounts.site,
      identity: person('Outside'),
    });
    await test.call('project.send', { id, message: 'x' });
    expect(await author(test.home.folder())).toBe('Everywhere <everywhere@example.invalid>');
    expect(await author(test.site.folder())).toBe('Outside <outside@example.invalid>');
    expect((await test.call('accounts.list')).map(({ identity }) => identity?.name)).toEqual([
      undefined,
      'Outside',
    ]);

    await test.call('project.choices', { id, choices: { identity: person('Here') } });
    await test.folder.write('a.txt', 'a');
    await test.call('project.send', { id, message: 'x' });
    for (const forge of [test.home, test.site])
      expect(await author(forge.folder())).toBe('Here <here@example.invalid>');
  });
});

describe('the destination', () => {
  it('follows the project, and can be changed for one send', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.call('project.choices', { id, choices: { destination: 'private' } });
    const first = await test.call('project.send', { id, message: 'x' });
    expect([first.private.status, first.public.status]).toEqual(['sent', 'skipped']);
    const second = await test.call('project.send', { id, message: 'x', sides: 'public' });
    expect([second.private.status, second.public.status]).toEqual(['skipped', 'sent']);
    // An empty list of choices follows the settings again.
    await test.call('project.choices', { id, choices: {} });
    expect((await test.call('app.start')).settings.projects).toEqual({});
    await test.folder.write('a.txt', 'a');
    const third = await test.call('project.send', { id, message: 'x' });
    expect([third.private.status, third.public.status]).toEqual(['sent', 'sent']);
  });

  it('that is only public keeps every barrier', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.git('add', '-f', '.env');
    const sent = await test.call('project.send', { id, message: 'x', sides: 'public' });
    expect(sent.public.status).toBe('blocked');
  });
});

describe('notifications', () => {
  it('say what happened when the window is not in front, except in quiet hours', async () => {
    const test = await createService();
    const { id } = await test.add();
    const send = async (): Promise<void> => {
      await test.folder.write('a.txt', String(Math.random()));
      await test.call('project.send', { id, message: 'x' });
    };
    const first = (await test.call('app.start')).settings.notifications;
    await test.call('app.settings', { notifications: { ...first, sent: true } });
    await send();
    expect(test.world.notified).toEqual([]);
    test.world.focused = false;
    await send();
    expect(test.world.notified).toHaveLength(1);
    expect(test.world.notified[0]?.[0]).toBe('Shop');
    test.site.down = true;
    await send();
    expect(test.world.notified).toHaveLength(2);
    test.site.down = false;

    const { notifications } = (await test.call('app.start')).settings;
    const choices = { notifications: { ...notifications, sent: false } };
    await test.call('project.choices', { id, choices });
    await send();
    expect(test.world.notified).toHaveLength(2);
    await test.call('project.choices', { id, choices: {} });
    const at = (hours: number): string =>
      new Date(Date.now() + hours * 3_600_000).toTimeString().slice(0, 5);
    await test.call('app.settings', { quietHours: { from: at(-1), to: at(1) } });
    await send();
    expect(test.world.notified).toHaveLength(2);
    await test.call('app.settings', { quietHours: { from: at(1), to: at(2) } });
    await send();
    expect(test.world.notified).toHaveLength(3);
  });
});

describe('backups', () => {
  const withBackup = async (): Promise<{ test: TestService; id: string }> => {
    const test = await createService(createMixed);
    const { id } = await test.add();
    return { test, id };
  };

  it('are listed, and the one that is needed stays', async () => {
    const { test, id } = await withBackup();
    const [needed] = await test.call('backups.list');
    if (!needed) throw new Error('no backup');
    expect(needed).toMatchObject({ id, kind: 'original', project: 'Shop', needed: true });
    expect(needed.size).toBeGreaterThan(1000);
    expect((await test.fails('backups.remove', { id, name: needed.name })).code).toBe(
      'invalid-input',
    );
    await test.call('project.remove', { id, restoreGit: false });
    const left = await test.call('backups.list');
    const original = left.find(({ name }) => name === needed.name);
    expect(original).toMatchObject({ project: null, needed: false });
    const rest = await test.call('backups.remove', { id, name: needed.name });
    expect(rest).toHaveLength(left.length - 1);
    expect((await test.call('journal.list'))[0]).toMatchObject({ action: 'remove-backup' });
  });

  it('that are needed stay, however old they are', async () => {
    const { test } = await withBackup();
    const { dataDirectory } = test.folder.context;
    const before = await test.call('backups.list');
    const later = Date.now() + 1000 * 86_400_000;
    expect(await removeOldBackups(dataDirectory, 30, later)).toBe(before.length - 1);
    expect((await test.call('backups.list')).map(({ needed }) => needed)).toEqual([true]);
  });

  it('are only deleted by age when asked, and nothing else is touched', async () => {
    const { test, id } = await withBackup();
    const root = path.join(test.folder.context.dataDirectory, 'sauvegardes', id);
    const outside = path.join(test.folder.directory, 'outside');
    const old = '20200101T000000-000Z-abcd-complete.git';
    for (const folder of [path.join(root, old), path.join(root, 'mine'), outside]) {
      await mkdir(folder);
      await writeFile(path.join(folder, 'file'), 'x');
    }
    await symlink(outside, path.join(root, '20200101T000000-000Z-abce-complete.git'));
    test.restart();
    await test.call('app.start');
    expect(await exists(path.join(root, old))).toBe(true);
    await test.call('app.settings', { backupDays: 30 });
    test.restart();
    await test.call('app.start');
    await expect.poll(() => exists(path.join(root, old))).toBe(false);
    expect(await readdir(outside)).toEqual(['file']);
    expect(await readdir(path.join(root, 'mine'))).toEqual(['file']);
    expect((await test.call('backups.list')).map(({ needed }) => needed)).toEqual([true]);
    for (const name of ['mine', '../outside', '..', old])
      expect((await test.fails('backups.remove', { id, name })).code).toBe('invalid-input');
  });
});

describe('the check of the protections', () => {
  it('repairs a hook that was removed, and says it', async () => {
    const test = await createService();
    const { id } = await test.add();
    expect(await test.call('security.check')).toMatchObject([{ id, state: 'intact' }]);
    await unlink(path.join(test.folder.project, '.git/hooks/pre-push'));
    expect(await test.call('security.check')).toMatchObject([{ id, state: 'repaired' }]);
    expect(await test.call('security.check')).toMatchObject([{ id, state: 'intact' }]);
  });
});

describe('programs', () => {
  it('are only those found here, or chosen in the window of the system', async () => {
    const test = await createService();
    const { id } = await test.add();
    expect((await test.fails('project.tool', { id, kind: 'editor' })).code).toBe('program-missing');
    const unknown = { kind: 'editor', choice: { to: 'known', id: 'nothing' } } as const;
    expect((await test.fails('app.tool', unknown)).code).toBe('program-missing');
    test.world.program = path.join(test.folder.project, 'src', 'app.js');
    const custom = { kind: 'editor', choice: { to: 'custom' } } as const;
    expect((await test.fails('app.tool', custom)).code).toBe('program-missing');
    test.world.program = process.execPath;
    expect((await test.call('app.tool', custom)).editor).toEqual({ file: process.execPath });
    await test.call('project.tool', { id, kind: 'editor' });
    const project = await realpath(test.folder.project);
    expect(test.world.started).toEqual([{ file: process.execPath, args: [project], cwd: project }]);
  });

  it('open the usual folder first', async () => {
    const test = await createService();
    await test.call('app.projectsFolder', { action: 'choose' });
    await test.call('setup.choose');
    expect(test.world.startFolders).toEqual([undefined, test.folder.project]);
    await test.call('app.projectsFolder', { action: 'forget' });
    expect((await test.call('app.start')).settings.projectsFolder).toBeNull();
  });
});

describe('files of themes and settings', () => {
  it('are refused when they hold anything else, and nothing changes', async () => {
    const test = await createService();
    const before = (await test.call('app.start')).settings;
    for (const text of [
      '',
      '{}',
      '<script>',
      JSON.stringify({ ...builtIn('brume'), css: '*{}' }),
    ]) {
      test.world.document = text;
      expect((await test.fails('theme.import')).code).toBe('invalid-file');
      expect((await test.fails('profile.choose')).code).toBe('invalid-file');
      expect((await test.fails('profile.apply')).code).toBe('invalid-file');
    }
    expect((await test.call('app.start')).settings).toEqual(before);
  });

  it('go from one computer to the other, without the tokens', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.call('app.settings', { theme: 'brume', sizeWarning: 20 });
    await test.call('project.automation', { id, automation: { before: ['git x'], after: [] } });
    await test.call('profile.export');
    const [file] = test.world.saved;
    if (!file) throw new Error('not saved');
    for (const word of [test.home.token, test.home.url, test.folder.directory, id, 'git x'])
      expect(file.content).not.toContain(word);

    const other = await createService();
    other.world.document = file.content;
    expect(await other.call('profile.choose')).toEqual({ sections: ['appearance', 'sending'] });
    // Only read until the user agrees.
    expect((await other.call('app.start')).settings.theme).toBe(DEFAULTS.theme);
    expect(await other.call('profile.apply')).toMatchObject({ theme: 'brume', sizeWarning: 20 });
    expect((await other.fails('profile.apply')).code).toBe('invalid-file');
  });

  it('protect the projects at once when they bring forbidden names', async () => {
    const test = await createService();
    const { id } = await test.add();
    test.world.document = exportProfile({ ...DEFAULTS, forbidden: ['*.memo'] });
    await test.call('profile.choose');
    await test.call('profile.apply');
    await test.folder.write('a.memo', 'x');
    const answer = await test.call('project.explain', { id, path: 'a.memo' });
    expect(answer.public).toMatchObject({ goes: false, rule: '*.memo' });
  });
});
