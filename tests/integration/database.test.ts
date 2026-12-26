import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATABASE_PASSWORD, databaseConfig, installFakeDatabase } from '../helpers/dump';
import { okGit } from '../helpers/sandbox';
import { createService, type TestService } from '../helpers/service';

const EXPORT = '.doublepush/base/shop.sql';
const files = async (folder: string): Promise<string[]> =>
  (await okGit(folder, 'ls-tree', '-r', '--name-only', 'main')).trim().split('\n');

async function withDatabase(): Promise<{
  test: TestService;
  id: string;
  programs: Awaited<ReturnType<typeof installFakeDatabase>>;
}> {
  const test = await createService();
  const programs = await installFakeDatabase(test.folder.directory);
  const { id } = await test.add();
  const input = { id, config: databaseConfig(), password: DATABASE_PASSWORD };
  const view = await test.call('project.database', input);
  expect(view).toMatchObject({ hasPassword: true, exports: [] });
  return { test, id, programs };
}

describe.skipIf(process.platform === 'win32')('the export of the database', () => {
  it('leaves with the private side, and never with the public one', async () => {
    const { test, id, programs } = await withDatabase();
    // What a computer that stopped in the middle of an export leaves behind.
    await test.folder.write(`${EXPORT}.0a1b2c.doublepush-tmp`, 'half');
    await test.folder.write('.doublepush/base/notes.txt', 'mine');
    const sent = await test.call('project.send', { id, message: 'x' });
    expect([sent.private.status, sent.public.status]).toEqual(['sent', 'sent']);
    const kept = (await files(test.home.folder())).filter((name) => name.includes('base'));
    expect(kept).toEqual([EXPORT]);
    expect(await okGit(test.home.folder(), 'show', `main:${EXPORT}`)).toContain('Ada');
    const all = await okGit(test.site.folder(), 'log', '--all', '--name-only', '--format=%B');
    expect(all).not.toContain('.doublepush');
    expect(test.steps.map(({ step }) => step)).toContain('exporting');

    // The password was in the file of options, and in no argument.
    const calls = await readFile(programs.calls, 'utf8');
    expect(calls).toContain(`password="${DATABASE_PASSWORD}"`);
    const commands = calls.split('\n').filter((line) => line.startsWith('/'));
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.join('\n')).not.toContain(DATABASE_PASSWORD);
    const known = await readdir(test.folder.context.dataDirectory, { recursive: true });
    expect(known.filter((name) => name.includes('identifiants'))).toEqual([]);
    expect(JSON.stringify(await test.call('app.start'))).not.toContain(DATABASE_PASSWORD);

    // Nothing new in the base: nothing new to send.
    const again = await test.call('project.send', { id, message: 'x' });
    expect(again.private.status).toBe('up-to-date');
  });

  it('is not made for a send that is only public', async () => {
    const { test, id, programs } = await withDatabase();
    await test.call('project.send', { id, message: 'x', sides: 'public' });
    await expect(readFile(programs.calls)).rejects.toThrow('ENOENT');
  });

  it('that fails keeps the previous one, sends nothing, then lets the user choose', async () => {
    const { test, id, programs } = await withDatabase();
    await test.call('project.send', { id, message: 'x' });
    await writeFile(programs.broken, '');
    await test.folder.write('a.txt', 'a');
    const refused = await test.call('project.send', { id, message: 'x' });
    expect(refused.databaseFailure?.code).toBe('database-failed');
    expect(refused.databaseFailure?.message).toContain('No access with');
    expect(JSON.stringify(refused)).not.toContain(DATABASE_PASSWORD);
    expect([refused.private.status, refused.public.status]).toEqual(['skipped', 'skipped']);
    expect(await files(test.home.folder())).not.toContain('a.txt');
    expect(await readFile(path.join(test.folder.project, EXPORT), 'utf8')).toContain('Ada');
    const [last] = await test.call('journal.list');
    expect(last?.outcome).toBe('failed');
    expect(JSON.stringify(last)).not.toContain(DATABASE_PASSWORD);

    const sent = await test.call('project.send', { id, message: 'x', withoutDatabase: true });
    expect(sent.databaseFailure).toBeNull();
    expect(await files(test.home.folder())).toEqual(expect.arrayContaining(['a.txt', EXPORT]));
  });

  it('is refused by the public side, even forced in with another tool', async () => {
    const { test, id } = await withDatabase();
    await test.call('project.send', { id, message: 'x' });
    await test.folder.git('add', '-f', EXPORT);
    expect((await test.call('project.send', { id, message: 'x' })).public.status).toBe('blocked');
    await test.folder.git('commit', '-q', '--no-verify', '-m', 'forced');
    await expect(test.folder.git('push', 'doublepush-public', 'HEAD:main')).rejects.toThrow();
    const all = await okGit(test.site.folder(), 'log', '--all', '--name-only', '--format=%B');
    expect(all).not.toContain('.doublepush');
  });

  it('comes back after a backup, once the name of the database was typed', async () => {
    const { test, id, programs } = await withDatabase();
    await test.call('project.databaseExport', { id });
    await writeFile(programs.data, "INSERT INTO customers VALUES ('Grace');\n");
    const wrong = { id, file: EXPORT, confirmed: 'shop2' };
    expect((await test.fails('project.databaseRestore', wrong)).code).toBe('invalid-input');
    const outside = { id, file: '../../etc/passwd', confirmed: 'shop' };
    expect((await test.fails('project.databaseRestore', outside)).code).toBe('invalid-input');
    await expect(readFile(programs.restored)).rejects.toThrow('ENOENT');

    const right = { id, file: EXPORT, confirmed: 'shop' };
    const { backup } = await test.call('project.databaseRestore', right);
    expect(await readFile(programs.restored, 'utf8')).toContain('Ada');
    expect(await readFile(path.join(backup, 'shop.sql'), 'utf8')).toContain('Grace');
    expect((await test.call('backups.list')).map(({ kind }) => kind)).toContain('base');

    // Without a backup, nothing is restored.
    await rm(programs.restored);
    await writeFile(programs.broken, '');
    expect((await test.fails('project.databaseRestore', right)).code).toBe('database-failed');
    await expect(readFile(programs.restored)).rejects.toThrow('ENOENT');
  });

  it('reads the .env again for its password, and forgets the one it kept', async () => {
    const { test, id, programs } = await withDatabase();
    const env =
      'DB_CONNECTION=mysql\nDB_DATABASE=shop\nDB_USERNAME=app\nDB_PASSWORD=S3cret-of-the-base\n';
    await test.folder.write('.env', env);
    const [found] = await test.call('project.databaseFromEnv', { id });
    expect(found).toMatchObject({ engine: 'mysql', database: 'shop', passwordKey: 'DB_PASSWORD' });
    expect(JSON.stringify(found)).not.toContain('S3cret-of-the-base');
    const password = { from: 'env', file: '.env', key: 'DB_PASSWORD' } as const;
    const config = databaseConfig({ password });
    const view = await test.call('project.database', { id, config, password: null });
    expect(view.hasPassword).toBe(false);
    await test.call('project.databaseExport', { id });
    expect(await readFile(programs.calls, 'utf8')).toContain('password="S3cret-of-the-base"');
    // Started again, DoublePush never saw this one in the keyring: nothing else hides it.
    test.restart();
    await writeFile(programs.broken, '');
    const failure = await test.fails('project.databaseExport', { id });
    expect(failure.message).toContain('No access with');
    expect(JSON.stringify([failure, await test.call('journal.list')])).not.toContain(
      DATABASE_PASSWORD,
    );
  });

  it('stops at the size limit', async () => {
    const { test, id, programs } = await withDatabase();
    const config = databaseConfig({ limitMb: 1 });
    await test.call('project.database', { id, config, password: null });
    await writeFile(programs.data, 'x'.repeat(1_100_000));
    expect((await test.fails('project.databaseExport', { id })).code).toBe('database-too-large');
    expect((await test.call('project.databaseView', { id })).exports).toEqual([]);
  });
});
