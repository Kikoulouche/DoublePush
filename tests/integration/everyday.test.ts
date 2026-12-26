import { chmod, readFile, stat, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FAKE } from '../helpers/secrets';
import { createService } from '../helpers/service';

const HOUR = 3_600_000;

describe('a .env.example', () => {
  it('is made of names alone, and leaves with the public side', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.write('.env', `API_SECRET=${FAKE.envValue}\n# note\nexport PORT="80"\n`);
    const [proposal] = await test.call('project.envExamples', { id });
    if (!proposal) throw new Error('nothing');
    expect(proposal).toMatchObject({ path: '.env.example', content: 'API_SECRET=\nPORT=\n' });
    const { content } = proposal;
    const other = { id, path: '.env.example', content: `${content}X=${FAKE.envValue}\n` };
    expect((await test.fails('project.writeEnvExample', other)).code).toBe('project-changed');
    const elsewhere = { id, path: '../.env.example', content };
    expect((await test.fails('project.writeEnvExample', elsewhere)).code).toBe('project-changed');
    const [done] = await test.call('project.writeEnvExample', {
      id,
      path: '.env.example',
      content,
    });
    expect(done?.added).toEqual([]);
    const sent = await test.call('project.send', { id, message: 'x' });
    expect(sent.public.status).toBe('sent');
  });
});

describe('an older version of a file', () => {
  it('comes back, and the one it replaces is kept', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.call('project.send', { id, message: 'first' });
    await test.folder.write('.env', 'API_SECRET=another-value-31\n');
    await test.call('project.send', { id, message: 'second' });
    const file = path.join(test.folder.project, '.env');
    if (process.platform !== 'win32') await chmod(file, 0o600);
    await test.folder.write('.env', 'API_SECRET=never-sent-99\n');

    const versions = await test.call('project.fileVersions', { id, path: '.env' });
    expect(versions.map(({ subject, current }) => [subject, current])).toEqual([
      ['second', false],
      ['first', false],
    ]);
    // Neither the list nor the journal says what is in the files.
    expect(JSON.stringify(versions)).not.toContain('another-value');
    const commit = versions[1]?.commit ?? '';
    expect(await test.call('project.commitFiles', { id, commit })).toContainEqual({
      path: '.env',
      kind: 'added',
    });
    const { backup } = await test.call('project.restoreFile', { id, path: '.env', commit });
    expect(await readFile(file, 'utf8')).toBe(`API_SECRET=${FAKE.envValue}\n`);
    expect(await readFile(path.join(backup ?? '', '.env'), 'utf8')).toContain('never-sent-99');
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    const kinds = (await test.call('backups.list')).map(({ kind }) => kind);
    expect(kinds).toContain('fichiers');

    // A file that is gone: nothing to keep.
    await unlink(file);
    const again = await test.call('project.restoreFile', { id, path: '.env', commit });
    expect(again.backup).toBeNull();
    expect(await readFile(file, 'utf8')).toContain(FAKE.envValue);
  });

  it('is never written outside of the project', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.call('project.send', { id, message: 'first' });
    const [version] = await test.call('project.fileVersions', { id, path: 'src/app.js' });
    const commit = version?.commit ?? '';
    for (const name of ['../out.js', '/etc/passwd', '.git/config', '.doublepush/x'])
      expect((await test.fails('project.restoreFile', { id, path: name, commit })).code, name).toBe(
        'invalid-input',
      );
    const unknown = { id, path: 'src/app.js', commit: 'f'.repeat(40) };
    expect((await test.fails('project.restoreFile', unknown)).code).toBe('invalid-input');
    if (process.platform === 'win32') return;
    const file = path.join(test.folder.project, 'src/app.js');
    const outside = path.join(test.folder.directory, 'outside.js');
    await unlink(file);
    await symlink(outside, file);
    const wanted = { id, path: 'src/app.js', commit };
    expect((await test.fails('project.restoreFile', wanted)).code).toBe('file-in-the-way');
    await expect(readFile(outside)).rejects.toThrow('ENOENT');
  });
});

describe('a reminder', () => {
  it('comes once the project has waited for too long, and not again at once', async () => {
    const test = await createService();
    const { id } = await test.add();
    test.world.focused = false;
    await test.call('project.send', { id, message: 'x' });
    test.world.notified = [];
    const now = Date.now();
    // Off by default.
    await test.folder.write('a.txt', 'a');
    await test.service.watch(now + 100 * HOUR);
    expect(test.world.notified).toEqual([]);

    await test.call('app.settings', { reminderHours: 8 });
    await test.service.watch(now + 7 * HOUR);
    expect(test.world.notified).toEqual([]);
    await test.service.watch(now + 9 * HOUR);
    expect(test.world.notified).toEqual([['Shop', 'This project is waiting to be sent.']]);
    await test.service.watch(now + 10 * HOUR);
    expect(test.world.notified).toHaveLength(1);
    await test.service.watch(now + 18 * HOUR);
    expect(test.world.notified).toHaveLength(2);

    await test.call('project.choices', { id, choices: { reminderHours: null } });
    await test.service.watch(now + 48 * HOUR);
    expect(test.world.notified).toHaveLength(2);
    await test.call('project.choices', { id, choices: {} });
    await test.call('project.send', { id, message: 'x' });
    test.world.notified = [];
    await test.service.watch(now + 96 * HOUR);
    expect(test.world.notified).toEqual([]);
  });
});

describe('a send from the icon near the clock', () => {
  it('opens the project first, unless the user chose otherwise', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.call('project.summary', { id });
    expect(await test.service.quickSend(id)).toBe(false);
    expect((await test.call('projects.list'))[0]?.private.state).not.toBe('up-to-date');
    await test.call('app.settings', { preview: false });
    expect(await test.service.quickSend(id)).toBe(true);
    expect((await test.call('projects.list'))[0]?.public?.state).toBe('up-to-date');
  });

  it('keeps every barrier', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.call('app.settings', { preview: false });
    await test.folder.write('src/app.js', FAKE.envValue);
    await test.call('project.summary', { id });
    await test.service.quickSend(id);
    expect(await test.folder.git('ls-remote', test.site.repositoryUrl())).toBe('');
  });
});
