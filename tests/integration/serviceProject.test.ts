import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { okGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';
import { createService } from '../helpers/service';

const files = async (folder: string): Promise<string[]> =>
  (await okGit(folder, 'ls-tree', '-r', '--name-only', 'main')).trim().split('\n');

describe('what was found private', () => {
  it('blocks the public side only, and can be ignored', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.write('config.js', `const token = '${FAKE.github}';\n`);
    const project = await test.call('project.open', { id });
    expect(project.public?.state).toBe('blocked');
    expect(project.findings.map(({ remedies }) => remedies)).toEqual([['ignore', 'accept']]);
    expect(JSON.stringify(project)).not.toContain(FAKE.github);
    const outcome = await test.call('project.send', { id, message: 'x' });
    expect([outcome.private.status, outcome.public.status]).toEqual(['sent', 'blocked']);
    expect(await files(test.home.folder())).toContain('config.js');

    const fingerprint = project.findings[0]?.finding.fingerprint ?? '';
    const after = await test.call('project.remedy', { id, fingerprint, remedy: 'ignore' });
    expect(after.findings).toEqual([]);
    expect(await readFile(path.join(test.folder.project, '.gitignore'), 'utf8')).toContain(
      '/config.js',
    );
    const second = await test.call('project.send', { id, message: 'x' });
    expect(second.public.status).toBe('sent');
    expect(await files(test.site.folder())).not.toContain('config.js');
    expect(await files(test.home.folder())).toContain('config.js');
  });

  it('can be a false alarm, that is remembered and can be taken back', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.write('docs.md', `Example: ${FAKE.github}\n`);
    const { findings } = await test.call('project.open', { id });
    const fingerprint = findings[0]?.finding.fingerprint ?? '';
    const accepted = await test.call('project.remedy', { id, fingerprint, remedy: 'accept' });
    expect(accepted.public?.state).toBe('to-send');
    expect(accepted.accepted).toHaveLength(1);
    test.restart();
    const revoked = await test.call('project.revoke', { id, fingerprint });
    expect(revoked.public?.state).toBe('blocked');
    const unknown = { id, fingerprint: '0'.repeat(64), remedy: 'accept' } as const;
    expect((await test.fails('project.remedy', unknown)).code).toBe('project-changed');
  });

  it('can stop being published', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.write('notes.txt', 'mine\n');
    await test.call('project.send', { id, message: 'x' });
    await test.folder.write('.gitignore', '.env\nnotes.txt\n');
    const { findings } = await test.call('project.open', { id });
    const found = findings.find(({ remedies }) => remedies.includes('untrack'));
    const fingerprint = found?.finding.fingerprint ?? '';
    const after = await test.call('project.remedy', { id, fingerprint, remedy: 'untrack' });
    expect(after.findings).toEqual([]);
    // The file itself stays.
    expect(await readFile(path.join(test.folder.project, 'notes.txt'), 'utf8')).toBe('mine\n');
    expect((await test.call('project.send', { id, message: 'y' })).public.status).toBe('sent');
    expect(await files(test.site.folder())).not.toContain('notes.txt');
    expect(await files(test.home.folder())).toContain('notes.txt');
  });
});

describe('the settings of a project', () => {
  it('change its name, its group and its exclusions', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.write('big/video.raw', 'x');
    const change = {
      id,
      name: 'Boutique',
      group: ' Clients ',
      exclusions: ['big/'],
      forbidden: [],
    };
    const project = await test.call('project.update', change);
    expect(project).toMatchObject({ name: 'Boutique', group: 'Clients', exclusions: ['big/'] });
    expect(project.preview.private.map((file) => file.path)).not.toContain('big/video.raw');
    test.restart();
    expect((await test.call('projects.list'))[0]).toMatchObject({ name: 'Boutique' });
    await test.call('project.remove', { id, restoreGit: false });
    expect(await readFile(path.join(test.folder.project, 'src/app.js'), 'utf8')).toContain('hello');
    const { settings } = await test.call('app.start');
    expect(settings.groups).toEqual({});
  });

  it('give it a public side later', async () => {
    const test = await createService();
    const project = await test.add({ public: { kind: 'none' } });
    const { id } = project;
    expect([project.public, project.publicUrl]).toEqual([null, null]);
    const first = await test.call('project.send', { id, message: 'x' });
    expect([first.private.status, first.public.status]).toEqual(['sent', 'skipped']);
    const target = { kind: 'address', url: test.site.repositoryUrl() } as const;
    const choice = { ...target, account: test.accounts.site };
    const request = { id, public: choice, confirmDiverged: false };
    // It must have been looked at just before.
    expect((await test.fails('project.connect', request)).code).toBe('project-changed');
    await test.call('project.analyze', { id });
    const connected = await test.call('project.connect', request);
    expect(connected.public?.state).toBe('to-send');
    await test.folder.write('new.txt', 'x');
    const second = await test.call('project.send', { id, message: 'y' });
    expect([second.private.status, second.public.status]).toEqual(['sent', 'sent']);
    expect(await files(test.site.folder())).not.toContain('.env');
  });

  it('speak the language of the interface, down to Git', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.write('config.js', `const token = '${FAKE.github}';\n`);
    await test.folder.git('add', 'config.js');
    await test.folder.git('commit', '-q', '-m', 'oops');
    const helper = `!f() { echo username=me; echo password=${test.site.token}; }; f`;
    const push = async (): Promise<string> =>
      test.folder.git('-c', `credential.helper=${helper}`, 'push', 'origin', 'main').then(
        () => 'sent',
        (error: unknown) => String(error),
      );
    await test.call('app.settings', { language: 'fr' });
    await test.call('project.open', { id });
    expect(await push()).toContain('jeton GitHub');
    await test.call('app.settings', { language: 'en' });
    await test.call('project.open', { id });
    expect(await push()).toContain('GitHub token');
  });
});

describe('the author of the versions', () => {
  it('is asked for when Git has none, and can be another one', async () => {
    const test = await createService();
    const { id } = await test.add();
    const identity = { name: 'Someone Else', email: 'else@example.invalid' };
    await test.call('app.settings', { identity });
    await test.call('project.send', { id, message: 'x' });
    for (const forge of [test.home, test.site])
      expect((await okGit(forge.folder(), 'log', '-1', '--format=%an <%ae> %cn')).trim()).toBe(
        'Someone Else <else@example.invalid> Someone Else',
      );
    await test.call('app.settings', { identity: null });
    await test.folder.git('config', 'user.name', '');
    await test.folder.write('a.txt', 'a');
    expect((await test.fails('project.send', { id, message: 'x' })).code).toBe('identity-missing');
  });
});

describe('the hook', () => {
  it('is repaired, and the user is told', async () => {
    const test = await createService();
    const { id } = await test.add();
    await unlink(path.join(test.folder.project, '.git/hooks/pre-push'));
    expect((await test.call('project.open', { id })).hookRepaired).toBe(true);
    expect((await test.call('project.open', { id })).hookRepaired).toBe(false);
  });
});
