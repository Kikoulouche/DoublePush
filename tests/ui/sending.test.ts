import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { addShop, launchApp, sendAs } from '../helpers/app';
import { okGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

const files = async (folder: string): Promise<string[]> =>
  (await okGit(folder, 'ls-tree', '-r', '--name-only', 'main')).trim().split('\n');

it('keeps going when one server is down, then retries', async () => {
  const test = await launchApp({ settings: { mode: 'advanced' } });
  const { page, home, site } = test;
  await addShop(test);
  site.down = true;
  await sendAs(test, 'First version');
  const result = page.getByRole('status', { name: 'Result of the send' });
  await result.waitFor();
  expect(await result.getByText('Sent.').count()).toBe(1);
  expect(await files(home.folder())).toContain('.env');
  // The commands, without the token.
  await result.getByText(/commands run/).click();
  const commands = await result.innerText();
  expect(commands).toContain('git ');
  expect(commands).not.toContain(home.token);

  // Offline is said on the list, and the project stays usable.
  home.down = true;
  await page.getByRole('button', { name: 'All projects' }).click();
  await page.getByText('Offline').first().waitFor();
  home.down = false;
  site.down = false;
  await page.getByRole('button', { name: 'Open my shop' }).click();
  await page.getByRole('button', { name: 'Retry the failed send' }).click();
  await result.waitFor();
  expect(await files(site.folder())).toEqual(['.gitignore', 'src/app.js']);
});

it('blocks a secret, and helps to keep it private', async () => {
  const test = await launchApp();
  const { page, home, site, folder } = test;
  await addShop(test);
  await sendAs(test, 'First version');
  await page.getByRole('status', { name: 'Result of the send' }).waitFor();
  await folder.write('config.js', `const token = '${FAKE.github}';\n`);
  await folder.write('docs.md', `Example: ${FAKE.stripe}\n`);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await page.getByText('The public send is blocked').waitFor();
  expect(await page.content()).not.toContain(FAKE.github);

  // The value never goes through the page: only where it is.
  const alarm = page.getByRole('listitem').filter({ hasText: 'docs.md, line 1' });
  await alarm.getByRole('button', { name: 'False alarm' }).click();
  const dialog = page.getByRole('dialog');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await alarm.getByRole('button', { name: 'False alarm' }).click();
  await dialog.getByRole('button', { name: 'Yes, this is not a secret' }).click();
  await dialog.waitFor({ state: 'detached' });
  const secret = page.getByRole('listitem').filter({ hasText: 'config.js, line 1' });
  await secret.getByRole('button', { name: 'Add to .gitignore' }).click();
  await page.getByText('The public send is blocked').waitFor({ state: 'detached' });
  await sendAs(test, 'Documentation');
  await page.getByRole('status', { name: 'Result of the send' }).waitFor();
  expect(await files(site.folder())).toEqual(['.gitignore', 'docs.md', 'src/app.js']);
  expect(await files(home.folder())).toContain('config.js');
});

it('protects a push made by another program, even without a screen', async () => {
  const test = await launchApp();
  const { folder, site } = test;
  await addShop(test);
  const push = async (): Promise<string> => {
    const env = { ...process.env };
    for (const name of [
      'DISPLAY',
      'WAYLAND_DISPLAY',
      'XDG_RUNTIME_DIR',
      'DBUS_SESSION_BUS_ADDRESS',
    ])
      Reflect.deleteProperty(env, name);
    const helper = `!f() { echo username=me; echo password=${site.token}; }; f`;
    const args = ['-c', `credential.helper=${helper}`, 'push', 'origin', 'main'];
    try {
      const { stderr } = await promisify(execFile)('git', args, { cwd: folder.project, env });
      return `sent ${stderr}`;
    } catch (error) {
      return String((error as { stderr?: string }).stderr);
    }
  };
  await folder.write('config.js', `const token = '${FAKE.github}';\n`);
  await folder.commit('oops', 'config.js');
  const blocked = await push();
  expect(blocked).toContain('config.js');
  expect(blocked).toContain('nothing was sent');
  expect(blocked).not.toContain(FAKE.github);
  await folder.git('update-ref', '-d', 'HEAD');
  await folder.git('reset', '-q');
  await folder.commit('clean', 'src/app.js');
  expect(await push()).toMatch(/^sent/);
  expect(await files(site.folder())).toEqual(['src/app.js']);
});
