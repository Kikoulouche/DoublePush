import { readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROJECT_FILE } from '../../src/core/projects/projectFile';
import { okGit } from '../helpers/sandbox';
import { createService, type TestService } from '../helpers/service';

const online = async (folder: string): Promise<string[]> =>
  (await okGit(folder, 'ls-tree', '-r', '--name-only', 'main')).trim().split('\n');

/** With another program: only the hook protects. The server accepts the connection. */
const pushByHand = (test: TestService): Promise<string> => {
  const helper = `!f() { echo username=me; echo password=${test.site.token}; }; f`;
  return test.folder.git('-c', `credential.helper=${helper}`, 'push', 'origin', 'main').then(
    () => 'sent',
    (error: unknown) => String(error),
  );
};

const files = { exclusions: ['node_modules/'], everywhere: false };

describe('names added to the forbidden list', () => {
  it('block the public side at once, in every project, and the hook too', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.write('notes.memo', 'private');
    await test.call('project.send', { id, message: 'First' });
    // Nothing forbade it yet: it left.
    expect(await online(test.site.folder())).toContain('notes.memo');

    await test.call('app.files', { ...files, forbidden: ['*.memo'] });
    await test.folder.write('notes.memo', 'more private');
    const sent = await test.call('project.send', { id, message: 'Second' });
    expect([sent.private.status, sent.public.status]).toEqual(['sent', 'blocked']);
    expect(JSON.stringify(sent.findings)).toContain('notes.memo');
    // Without DoublePush, the hook knows the new name as well.
    await test.folder.git('commit', '-q', '-am', 'By hand');
    expect(await pushByHand(test)).toContain('notes.memo');
    expect(await okGit(test.site.folder(), 'show', 'main:notes.memo')).toBe('private');
  });

  it('reach the hook of a project that is not open', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.call('project.send', { id, message: 'First' });
    await test.call('app.files', { ...files, forbidden: ['*.memo'] });
    await test.folder.write('notes.memo', 'private');
    await test.folder.commit('By hand', 'notes.memo');
    expect(await pushByHand(test)).toContain('notes.memo');
    expect(await online(test.site.folder())).not.toContain('notes.memo');
  });

  it('keep a new file out of the public side, even one that is an exception', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.write('.env.example', 'KEY=');
    await test.folder.write('a.memo', 'x');
    const project = await test.call('project.open', { id });
    expect(project.preview.public?.map((file) => file.path)).toEqual(
      expect.arrayContaining(['.env.example', 'a.memo']),
    );
    const change = { id, name: 'Shop', group: '', exclusions: [], forbidden: ['.env.example'] };
    await test.call('project.update', change);
    await test.call('app.files', { ...files, forbidden: ['*.memo'] });
    const sent = await test.call('project.send', { id, message: 'x' });
    expect([sent.private.status, sent.public.status]).toEqual(['sent', 'sent']);
    const names = await online(test.site.folder());
    expect(names).not.toContain('.env.example');
    expect(names).not.toContain('a.memo');
    expect(await online(test.home.folder())).toEqual(
      expect.arrayContaining(['.env', '.env.example', 'a.memo']),
    );
  });

  it('travel with the project, and what arrives can only add some', async () => {
    const test = await createService();
    const { id } = await test.add();
    const change = { id, name: 'Shop', group: '', exclusions: [], forbidden: ['*.memo'] };
    await test.call('project.update', change);
    await test.call('project.send', { id, message: 'x' });
    const shared = JSON.parse(
      await okGit(test.home.folder(), 'show', `main:${PROJECT_FILE}`),
    ) as object;
    expect(shared).toMatchObject({ forbidden: ['*.memo'] });
    expect(await online(test.site.folder())).not.toContain(PROJECT_FILE);

    // Another computer sends a file without this name, and with another one.
    const copy = path.join(test.folder.directory, 'elsewhere');
    await okGit(test.folder.directory, 'clone', '-q', '-b', 'main', test.home.folder(), copy);
    const file = path.join(copy, PROJECT_FILE);
    await writeFile(file, JSON.stringify({ ...shared, forbidden: ['*.other'] }));
    await okGit(copy, 'commit', '-q', '-am', 'Elsewhere');
    await okGit(copy, 'push', '-q', 'origin', 'HEAD:main');
    await test.call('project.receive', { id, decisions: {} });
    const { forbidden } = await test.call('project.open', { id });
    expect([...forbidden].sort()).toEqual(['*.memo', '*.other']);
  });

  it('are refused when they would match everything', async () => {
    const test = await createService();
    for (const name of ['*', 'a/b', ''])
      expect((await test.fails('app.files', { ...files, forbidden: [name] })).code).toBe(
        'invalid-input',
      );
    expect((await test.call('app.start')).settings.forbidden).toEqual([]);
  });
});

describe('exclusions', () => {
  it('can change in every project without losing those of each one', async () => {
    const test = await createService();
    const { id } = await test.add({ exclusions: ['node_modules/', 'own/'] });
    const change = { exclusions: ['cache/'], forbidden: [] };
    await test.call('app.files', { ...change, everywhere: false });
    expect((await test.call('project.open', { id })).exclusions).toEqual(['node_modules/', 'own/']);
    await test.call('app.reset', { section: 'files' });
    await test.call('app.files', { ...change, everywhere: true });
    expect((await test.call('project.open', { id })).exclusions).toEqual(['own/', 'cache/']);
  });
});

describe('the test of a file', () => {
  const ask = async (test: TestService, id: string, file: string): Promise<string> => {
    const { private: home, public: site } = await test.call('project.explain', { id, path: file });
    const side = (goes: boolean, ...details: (string | null | undefined)[]): string =>
      [goes ? 'yes' : 'no', ...details.filter((item) => item != null)].join(' ');
    return [
      side(home.goes, home.reason, home.rule),
      site ? side(site.goes, site.reason, site.rule, site.source) : 'none',
    ].join(', ');
  };

  it('tells where it goes, and which rule decides', async () => {
    const test = await createService();
    const { id } = await test.add({ exclusions: ['node_modules/', '*.iso', '!keep.iso'] });
    await writeFile(path.join(test.folder.project, '.gitignore'), '.env\n*.log\n!keep.log\n');
    for (const [file, answer] of [
      ['src/app.js', 'yes everything, yes allowed'],
      ['not/there/yet.js', 'yes everything, yes allowed'],
      ['.env', 'yes everything, no forbidden .env'],
      ['conf/server.key', 'yes everything, no forbidden *.key'],
      ['a.log', 'yes everything, no gitignore *.log .gitignore:2'],
      ['keep.log', 'yes everything, yes allowed'],
      ['node_modules/x/y.js', 'no excluded node_modules/, yes allowed'],
      ['disk.iso', 'no excluded *.iso, yes allowed'],
      ['keep.iso', 'yes everything, yes allowed'],
      ['.git/config', 'no git-folder, no git-folder'],
    ] as const)
      expect(await ask(test, id, file), file).toBe(answer);
    const full = path.join(test.folder.project, 'src', 'app.js');
    expect((await test.call('project.explain', { id, path: full })).path).toBe('src/app.js');
    if (process.platform !== 'win32') {
      const link = path.join(test.folder.directory, 'link');
      await symlink(test.folder.project, link);
      const linked = path.join(link, 'not', 'there.js');
      expect((await test.call('project.explain', { id, path: linked })).path).toBe('not/there.js');
    }
    const outside = path.join(test.folder.directory, 'other', 'x.js');
    expect((await test.fails('project.explain', { id, path: outside })).code).toBe('invalid-input');
  });

  it('agrees with what a send really does', async () => {
    const test = await createService();
    const { id } = await test.add({ exclusions: ['*.iso'] });
    const names = ['.env', 'a.pem', 'b.iso', 'c.txt', 'd/.env.production', 'd/e.txt', 'é à.txt'];
    for (const name of names) await test.folder.write(name, 'x');
    await test.call('project.send', { id, message: 'x' });
    const list = async (folder: string): Promise<string[]> =>
      (await okGit(folder, 'ls-tree', '-r', '-z', '--name-only', 'main')).split('\0');
    const [home, site] = [await list(test.home.folder()), await list(test.site.folder())];
    for (const name of names) {
      const answer = await test.call('project.explain', { id, path: name });
      expect([answer.private.goes, answer.public?.goes], name).toEqual([
        home.includes(name),
        site.includes(name),
      ]);
    }
  });

  it('says when a file is already public, and refuses what is outside', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.write('a.memo', 'x');
    await test.call('project.send', { id, message: 'x' });
    await test.call('app.files', { ...files, forbidden: ['*.memo'] });
    const answer = await test.call('project.explain', { id, path: 'a.memo' });
    expect(answer.public).toMatchObject({ goes: false, reason: 'forbidden', blocks: true });
    for (const file of ['../outside', '/etc/passwd', '.', 'src/../..'])
      expect((await test.fails('project.explain', { id, path: file })).code).toBe('invalid-input');
    expect(await readFile(path.join(test.folder.project, 'a.memo'), 'utf8')).toBe('x');
  });
});
