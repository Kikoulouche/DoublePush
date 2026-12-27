import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { addShop, check, launchApp, sendAs, type TestApp } from '../helpers/app';
import { exists } from '../../src/core/projects/copy';
import { okGit, temporaryDirectory } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

/** Another computer: a plain copy of each server, that sends back what it changed. */
async function elsewhere(test: TestApp, files: Record<string, string>): Promise<void> {
  const copy = path.join(test.folder.directory, `elsewhere ${Date.now()}`);
  await okGit(test.folder.directory, 'clone', '-q', '-b', 'main', test.home.folder(), copy);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(copy, name)), { recursive: true });
    await writeFile(path.join(copy, name), content);
  }
  await okGit(copy, 'add', '-A');
  await okGit(copy, 'commit', '-q', '-m', 'Elsewhere');
  await okGit(copy, 'push', '-q', 'origin', 'HEAD:main');
}

it('receives the work of another computer, and settles conflicts', async () => {
  const test = await launchApp();
  const { page, folder, app } = test;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await addShop(test);
  await sendAs(test, 'First version');
  await page.getByRole('status', { name: 'Result of the send' }).waitFor();

  await elsewhere(test, {
    '.env': 'API_SECRET=value-there\nPORT=2\n',
    'src/app.js': 'theirs\n',
    'src/new.js': 'new\n',
  });
  await folder.write('.env', 'API_SECRET=value-here\n');
  await folder.write('src/app.js', 'mine\n');
  await button('Projects').click();
  await page.getByText('Server is ahead').first().waitFor();
  await button('Open my shop').click();
  await page.getByText('A server is ahead').waitFor();
  await check(page, 'behind');
  await button('Get the latest changes').click();

  const panel = page.getByRole('region', { name: '2 files changed on both sides' });
  await panel.waitFor();
  await check(page, 'conflicts');
  const finish = button('Finish the update');
  expect(await finish.isDisabled()).toBe(true);
  // Hidden until asked for.
  expect(await page.content()).not.toContain('value-');
  await button('Show the values of API_SECRET').click();
  await panel.getByText('value-there').waitFor();
  await check(page, 'values');
  await button('Hide the values of API_SECRET').click();
  expect(await page.content()).not.toContain('value-');
  await panel
    .getByRole('group', { name: 'API_SECRET' })
    .getByLabel(/^Keep mine/)
    .check();

  const file = panel.getByRole('group', { name: 'Version to keep' });
  await button('See both versions').click();
  await panel.getByRole('region', { name: 'Server' }).getByText('theirs').waitFor();
  await check(page, 'versions');
  await file.getByLabel('Join both in an editor').check();
  // The editor of the system, replaced by one that remembers its file.
  await app.evaluate(({ shell }) => {
    shell.openPath = (target) => {
      Object.assign(globalThis, { opened: target });
      return Promise.resolve('');
    };
  });
  await button('Open in the editor').click();
  await expect
    .poll(() => app.evaluate(() => (globalThis as { opened?: string }).opened))
    .toMatch(/app\.js\.txt$/);
  await finish.click();
  await page.getByText('A file in conflict is not finished.').waitFor();
  await page.getByRole('radio', { name: 'Keep the one from the server' }).last().check();
  await panel
    .getByRole('group', { name: 'API_SECRET' })
    .getByLabel(/^Keep mine/)
    .check();
  await finish.click();

  const result = page.getByRole('status', { name: 'Result of the update' });
  await result.waitFor();
  await check(page, 'received');
  const read = (name: string): Promise<string> => readFile(path.join(folder.project, name), 'utf8');
  expect(await read('.env')).toBe('API_SECRET=value-here\nPORT=2\n');
  expect(await read('src/app.js')).toBe('theirs\n');
  expect(await read('src/new.js')).toBe('new\n');
});

it('gets a project back on a computer that does not have it', async () => {
  // A program that installs dependencies, on a computer that may not have any.
  const bin = await temporaryDirectory();
  await writeFile(path.join(bin, 'cargo'), `#!/bin/sh\ntouch installed\n`);
  await chmod(path.join(bin, 'cargo'), 0o755);
  const env = { PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}` };
  const test = await launchApp({ env });
  const { page, folder, site } = test;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await addShop(test);
  await folder.write('Cargo.lock', '');
  await sendAs(test, 'First version');
  await page.getByRole('status', { name: 'Result of the send' }).waitFor();

  // The same accounts, and the project taken out: as a new computer would be.
  await page.getByRole('tab', { name: 'Settings' }).click();
  await button('Remove this project').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Remove/ })
    .click();
  await page.getByText('No project yet').waitFor();
  await button('Get a project back').click();
  await check(page, 'recover');
  await page.getByLabel('Repository', { exact: true }).selectOption({ index: 1 });
  await button('Get this repository').click();
  await page.getByText('Project found').waitFor();
  const parent = path.join(folder.directory, 'projects');
  await mkdir(parent);
  await test.chooses(parent);
  await button('Choose the location').click();
  await page.getByLabel('Name of the new folder').fill('shop');
  await page.getByLabel('A repository of one of my accounts').check();
  await page.getByLabel('Account', { exact: true }).selectOption({ label: `me, ${site.url}` });
  await page.getByLabel('Repository', { exact: true }).selectOption({ index: 1 });
  await check(page, 'destination');
  await button('Create the folder').click();
  await page.getByRole('tab', { name: 'Changes' }).waitFor();
  expect(await readFile(path.join(parent, 'shop/.env'), 'utf8')).toContain(FAKE.envValue);
  expect(await page.getByText('Up to date').count()).toBe(2);
  await check(page, 'recovered');

  // The program is a script here, which Windows would not start.
  if (process.platform !== 'win32') {
    const installed = path.join(parent, 'shop/installed');
    await button('Run “cargo fetch --locked”').click();
    const dialog = page.getByRole('dialog');
    await check(page, 'install');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(await exists(installed)).toBe(false);
    await button('Run “cargo fetch --locked”').click();
    await dialog.getByRole('button', { name: 'Run the command' }).click();
    await page.getByText('Dependencies installed.').waitFor();
    expect(await exists(installed)).toBe(true);
  }

  await writeFile(path.join(parent, 'shop/.env'), 'A=1\r\n');
  await button('Refresh').click();
  await page.getByText('Windows line endings in a .env file').waitFor();
  await check(page, 'traps');
  await button('Convert for Linux and Windows').click();
  await page.getByText('Windows line endings in a .env file').waitFor({ state: 'detached' });
  expect(await readFile(path.join(parent, 'shop/.env'), 'utf8')).toBe('A=1\n');
});
