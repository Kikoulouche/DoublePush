import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exists } from '../../src/core/projects/copy';
import { PROJECT_FILE } from '../../src/core/projects/projectFile';
import { okGit } from '../helpers/sandbox';
import { createService, type TestService } from '../helpers/service';

/** A program of the tests: writes its arguments in a file, and ends as asked. */
async function script(test: TestService): Promise<(name: string, code?: number) => string> {
  const file = path.join(test.folder.directory, 'record it.mjs');
  await writeFile(
    file,
    `import { appendFileSync } from 'node:fs';
const [name, code, ...rest] = process.argv.slice(2);
appendFileSync(${JSON.stringify(path.join(test.folder.directory, 'log'))}, name + ' ' + process.cwd() + rest.join() + '\\n');
appendFileSync(name + '.built', 'x');
process.exit(Number(code));`,
  );
  return (name, code = 0) => `"${process.execPath}" "${file}" ${name} ${code}`;
}

const names = (folder: string): Promise<string> =>
  okGit(folder, 'ls-tree', '-r', '--name-only', 'main');

describe('commands around a send', () => {
  it('run in the project, before and after, and what they make is sent', async () => {
    const test = await createService();
    const { id } = await test.add();
    const run = await script(test);
    const automation = { before: [run('one'), run('two')], after: [run('three')] };
    const saved = await test.call('project.automation', { id, automation });
    expect(saved.automation).toEqual(automation);
    test.restart();
    const sent = await test.call('project.send', { id, message: 'x' });
    expect(sent).toMatchObject({ commandFailure: null, public: { status: 'sent' } });
    expect(test.steps.map(({ step }) => step)).toEqual([
      'running-before',
      'contacting',
      'committing',
      'sending-private',
      'sending-public',
      'running-after',
    ]);
    const { project, directory } = test.folder;
    const root = await realpath(project);
    expect(await readFile(path.join(directory, 'log'), 'utf8')).toBe(
      `one ${root}\ntwo ${root}\nthree ${root}\n`,
    );
    for (const forge of [test.home, test.site]) {
      expect(await names(forge.folder())).toContain('two.built');
      expect(await names(forge.folder())).not.toContain('three.built');
    }
  });

  it('that fail before stop the public side only', async () => {
    const test = await createService();
    const { id } = await test.add();
    const run = await script(test);
    const automation = { before: [run('one', 3), run('two')], after: [run('three')] };
    await test.call('project.automation', { id, automation });
    const sent = await test.call('project.send', { id, message: 'x' });
    expect([sent.private.status, sent.public.status]).toEqual(['sent', 'blocked']);
    expect(sent.commandFailure).toMatchObject({
      when: 'before',
      failure: { code: 'command-failed' },
    });
    expect(await readFile(path.join(test.folder.directory, 'log'), 'utf8')).toMatch(/^one .*\n$/);
    expect((await okGit(test.site.folder(), 'for-each-ref')).trim()).toBe('');
    expect((await test.call('journal.list'))[0]).toMatchObject({
      action: 'send',
      outcome: 'partial',
      private: 'sent',
      public: 'blocked',
    });
    // Once repaired, the public side catches up.
    await test.call('project.automation', { id, automation: { before: [], after: [] } });
    const again = await test.call('project.send', { id, message: 'x' });
    expect(again.public.status).toBe('sent');
  });

  it('that fail after are told, and nothing is taken back', async () => {
    const test = await createService();
    const { id } = await test.add();
    const run = await script(test);
    await test.call('project.automation', { id, automation: { before: [], after: [run('a', 1)] } });
    const sent = await test.call('project.send', { id, message: 'x' });
    expect([sent.private.status, sent.public.status]).toEqual(['sent', 'sent']);
    expect(sent.commandFailure?.when).toBe('after');
  });

  it('do not run after a send that failed, and can be cancelled', async () => {
    const test = await createService();
    const { id } = await test.add();
    const run = await script(test);
    await test.call('project.automation', { id, automation: { before: [], after: [run('a')] } });
    test.site.down = true;
    const sent = await test.call('project.send', { id, message: 'x' });
    expect(sent.public.status).toBe('failed');
    expect(await exists(path.join(test.folder.project, 'a.built'))).toBe(false);
    test.site.down = false;

    const wait = `"${process.execPath}" -e "setTimeout(Object, 60000)"`;
    await test.call('project.automation', { id, automation: { before: [wait], after: [] } });
    test.steps.length = 0;
    const sending = test.fails('project.send', { id, message: 'x' });
    await expect.poll(() => test.steps.length).toBe(1);
    await test.call('project.cancel', { id });
    expect((await sending).code).toBe('aborted');
  });

  it('cannot get around the protections', async () => {
    const test = await createService();
    const { id } = await test.add();
    const git = (args: string): string => `git ${args}`;
    const before = [
      git('config core.hooksPath /nowhere'),
      git('add -f .env'),
      git('commit -q -m Leak'),
    ];
    await test.call('project.automation', { id, automation: { before, after: [] } });
    const sent = await test.call('project.send', { id, message: 'x' });
    expect([sent.private.status, sent.public.status]).toEqual(['sent', 'blocked']);
    expect((await okGit(test.site.folder(), 'for-each-ref')).trim()).toBe('');
  });

  it('never come from a file of the project', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.call('project.send', { id, message: 'x' });
    const copy = path.join(test.folder.directory, 'elsewhere');
    await okGit(test.folder.directory, 'clone', '-q', '-b', 'main', test.home.folder(), copy);
    const file = path.join(copy, PROJECT_FILE);
    const shared = JSON.parse(await readFile(file, 'utf8')) as object;
    const automation = { before: ['touch pwned'], after: [] };
    await writeFile(file, JSON.stringify({ ...shared, automation }));
    await okGit(copy, 'commit', '-q', '-am', 'Elsewhere');
    await okGit(copy, 'push', '-q', 'origin', 'HEAD:main');
    await test.call('project.receive', { id, decisions: {} });
    expect((await test.call('project.open', { id })).automation).toEqual({ before: [], after: [] });
    await test.folder.write('a.txt', 'a');
    await test.call('project.send', { id, message: 'x' });
    expect(await exists(path.join(test.folder.project, 'pwned'))).toBe(false);
  });

  it('are refused when they need a shell, and forgotten with the project', async () => {
    const test = await createService();
    const { id } = await test.add();
    for (const line of ['a && b', '"a', 'a\nb', ' '])
      expect(
        (await test.fails('project.automation', { id, automation: { before: [line], after: [] } }))
          .code,
        line,
      ).toBe('invalid-input');
    await test.call('project.automation', { id, automation: { before: ['git x'], after: [] } });
    await test.call('project.choices', { id, choices: { preview: false } });
    await test.call('project.remove', { id, restoreGit: false });
    const { settings } = await test.call('app.start');
    expect([settings.automation, settings.projects]).toEqual([{}, {}]);
  });
});
