import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { okGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';
import { createService } from '../helpers/service';
import { outputOf, rendererOf, runThere, startInstalled, userFolders } from './installed';

const program = process.env['TEST_PACKAGE_PROGRAM'] ?? '';
const kind = process.env['TEST_PACKAGE_KIND'] ?? '';

it(`works once installed (${kind})`, async () => {
  const test = await createService();
  const { folder, home, site, accounts } = test;
  const { id } = await test.add();
  await test.call('app.settings', {
    welcomed: true,
    language: 'en',
    updates: { mode: 'never', channel: 'stable', ignored: null },
  });
  const env = await userFolders(test);
  const app = await startInstalled(program, env, folder.directory);
  await app.page.getByRole('heading', { name: 'Projects', level: 1 }).waitFor();

  const start = await app.call('app.start');
  expect(start.git).toHaveProperty('version');
  expect((await app.call('updates.state')).kind).toBe(kind);
  // The fonts and the pictures are in the package too.
  await app.page.waitForFunction('document.fonts.ready.then(() => document.fonts.size > 0)');
  expect(await app.page.evaluate('document.querySelector("nav img").naturalWidth')).toBeGreaterThan(
    0,
  );

  const renderer = await rendererOf(env['XDG_DATA_HOME'] ?? '');
  expect(renderer.command).not.toContain('--no-sandbox');
  expect(/^Seccomp:\s+(\d)/m.exec(renderer.status)?.[1]).toBe('2');

  // Git starts the package itself twice: for the token, and for the last check.
  await app.call('accounts.renew', { id: accounts.home, token: home.token });
  await app.call('accounts.renew', { id: accounts.site, token: site.token });
  await folder.write('.env', `KEY=${FAKE.envValue}\n`);
  await folder.write('page.html', 'hello\n');
  await app.call('project.open', { id });
  const sent = await app.call('project.send', { id, message: 'From the package' });
  expect([sent.private.status, sent.public.status], JSON.stringify(sent)).toEqual(['sent', 'sent']);
  expect(await okGit(home.folder(), 'ls-tree', '-r', '--name-only', 'main')).toContain('.env');
  const published = await okGit(site.folder(), 'ls-tree', '-r', '--name-only', 'main');
  expect(published).toContain('page.html');
  expect(published).not.toContain('.env\n');

  // From a terminal, without DoublePush.
  const push = (): Promise<{ code: number | null; text: string }> => {
    const login = Buffer.from(`me:${site.token}`).toString('base64');
    const header = `http.extraHeader=Authorization: Basic ${login}`;
    return outputOf(
      runThere(['git', '-c', header, 'push', 'origin', 'HEAD'], { cwd: folder.project, env }),
    );
  };
  await folder.write('page.html', 'hello again\n');
  await folder.commit('By hand', 'page.html');
  const allowed = await push();
  expect(allowed.code, allowed.text).toBe(0);
  await folder.write('page.html', `${FAKE.envValue}\n`);
  await folder.commit('A leak', 'page.html');
  const before = await okGit(site.folder(), 'rev-parse', 'main');
  const refused = await push();
  expect(refused.code).not.toBe(0);
  expect(refused.text).toContain('push blocked');
  expect(await okGit(site.folder(), 'rev-parse', 'main')).toBe(before);

  await app.close();
  await writeFile(path.join(folder.directory, 'log'), app.log());
  expect(app.log()).not.toContain(home.token);
});
