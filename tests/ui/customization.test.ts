import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { expect, it } from 'vitest';
import texts from '../../src/i18n/en.json';
import { addShop, launchApp, sendAs, type TestApp } from '../helpers/app';
import { okGit } from '../helpers/sandbox';

const color = (page: Page, name: string): Promise<string> =>
  page.evaluate((wanted) => {
    const { document, getComputedStyle } = globalThis as unknown as {
      document: { documentElement: object };
      getComputedStyle: (element: object) => { getPropertyValue: (name: string) => string };
    };
    return getComputedStyle(document.documentElement).getPropertyValue(`--dp-${wanted}`).trim();
  }, name);

const saved = async (test: TestApp): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(path.join(test.configDirectory, 'reglages.json'), 'utf8')) as Record<
    string,
    unknown
  >;

it('changes the appearance: theme editor, layout, import', async () => {
  const test = await launchApp();
  const { page, folder } = test;
  const button = (name: string | RegExp) =>
    test.page.getByRole('button', { name, exact: typeof name === 'string' });
  await button('Settings').click();
  const original = await color(page, 'fond');
  await button('Create a theme').click();
  const background = page.getByLabel(/^Window background, colour code/).first();
  await background.fill('#102030');
  // Shown at once, and forgotten if it is not saved.
  await expect.poll(() => color(page, 'fond')).toBe('#102030');
  await background.fill('red;}');
  await page.getByText(texts['theme.invalid']).waitFor();
  expect(await color(page, 'fond')).toBe('#102030');
  expect(await button('Save').isDisabled()).toBe(true);
  await button('Cancel').click();
  await expect.poll(() => color(page, 'fond')).toBe(original);

  await button('Create a theme').click();
  await page.getByLabel('Name of the theme').fill('Night');
  await background.fill('#F0F0F0');
  await page.getByText(/hard to read/).waitFor();
  await background.fill('#050607');
  await page.getByText(texts['theme.contrast.ok']).waitFor();
  await button('Save').click();
  await page.getByRole('radio', { name: 'Night' }).waitFor();
  expect(await page.getByRole('radio', { name: 'Night' }).isChecked()).toBe(true);

  // A file that is more than colours.
  const theme = path.join(folder.directory, 'theme.json');
  await writeFile(theme, '{"nom":"x","css":"*{display:none}"}');
  await test.chooses(theme);
  await button('Import a theme').click();
  await page.getByText(texts['error.invalid-file.what']).waitFor();

  await page.getByRole('radio', { name: 'On the right' }).check();
  await page.getByRole('radio', { name: 'Compact' }).check();
  await test.restart();
  await expect.poll(() => color(test.page, 'fond')).toBe('#050607');
  const left = async (role: 'navigation' | 'main'): Promise<number> =>
    (await test.page.getByRole(role).first().boundingBox())?.x ?? 0;
  await expect.poll(async () => (await left('navigation')) > (await left('main'))).toBe(true);

  await button('Settings').click();
  await button('Delete : Night').click();
  await test.page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => color(test.page, 'fond')).not.toBe('#050607');
});

it('changes the shortcuts, and refuses the ones that clash', async () => {
  const test = await launchApp();
  const { page } = test;
  await page.getByText('No project yet').waitFor();
  await page.keyboard.press('Control+,');
  await page.getByRole('heading', { name: 'Settings', level: 1 }).waitFor();
  await page.getByRole('tab', { name: 'Shortcuts' }).click();
  const journal = page.getByRole('button', { name: /^Change the shortcut: Open the journal/ });
  await journal.click();
  await page.keyboard.press('F5');
  await page.getByText(/F5 is already/).waitFor();
  await journal.click();
  await page.keyboard.press('Control+c');
  await page.getByText(/Ctrl\+C is reserved/).waitFor();
  await journal.click();
  await page.keyboard.press('Control+Shift+j');
  await expect
    .poll(async () => (await saved(test))['shortcuts'])
    .toMatchObject({ journal: 'Ctrl+Shift+J' });
  await page.keyboard.press('Control+Shift+j');
  await page.getByRole('heading', { name: 'Journal', level: 1 }).waitFor();
});

it('finds every setting, whatever its category', async () => {
  const { page } = await launchApp();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const field = page.getByRole('searchbox');
  const main = page.getByRole('main');
  for (const [text, found] of [
    ['quiet', texts['notifications.quiet']],
    ['CONVENTIONAL', texts['sending.conventional']],
    ['forbidden', texts['files.forbidden']],
    ['terminal', texts['tools.terminal']],
    ['spacing', texts['settings.density']],
    ['backups', texts['backups.title']],
    ['journal', texts['shortcuts.action.journal']],
  ] as const) {
    await field.fill(text);
    await main.getByText(found, { exact: true }).first().waitFor();
    // The other categories disappear entirely.
    expect(await main.getByRole('heading', { level: 2 }).count(), text).toBeLessThan(4);
  }
  await field.fill('zzz');
  await page.getByText(/^No setting matches/).waitFor();
  await field.fill('');
  await page.getByRole('tab', { name: 'Appearance' }).waitFor();
});

it('sends with a template, a type and commands, and shows the projects as asked', async () => {
  const test = await launchApp({
    settings: {
      conventional: true,
      templates: ['work on {project}'],
      columns: ['branch', 'folder'],
      projectsLayout: 'cards',
    },
  });
  const { page, folder, home, site } = test;
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' });
  const last = (forge: typeof home): Promise<string> =>
    okGit(forge.folder(), 'log', '-1', '--format=%s', 'main');
  await addShop(test);
  await page.getByLabel(texts['sending.template'], { exact: true }).selectOption({ index: 1 });
  expect(await page.getByLabel('Describe what changed').inputValue()).toBe('work on my shop');
  await page.getByLabel(texts['sending.type'], { exact: true }).selectOption('fix');
  await page.getByLabel(texts['sending.scope'], { exact: true }).fill('cart');
  await page.getByLabel(texts['sending.to'], { exact: true }).selectOption('private');
  await button(texts['changes.send.private']).click();
  await page.getByRole('status', { name: 'Result of the send' }).waitFor();
  expect(await last(home)).toBe('fix(cart): work on my shop');
  expect(await okGit(site.folder(), 'for-each-ref')).toBe('');

  // Commands are shown whole, and nothing is kept without the agreement.
  await page.getByRole('tab', { name: 'Settings' }).click();
  const command = `"${process.execPath}" -e "process.exit(1)"`;
  await page.getByLabel(texts['ps.automation.before'], { exact: true }).fill(command);
  const form = page.getByRole('region', { name: texts['ps.automation'] });
  await form.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('dialog').getByText(command, { exact: true }).waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect((await saved(test))['automation'] ?? {}).toEqual({});
  await form.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });

  // A setting of this project, then the global one again.
  await button(`${texts['ps.override']} : ${texts['sending.preview']}`).click();
  await page.getByLabel(texts['sending.preview'], { exact: true }).click();
  await expect
    .poll(async () => JSON.stringify((await saved(test))['projects']))
    .toMatch(/:\{"preview":false\}\}$/);
  await button(`${texts['ps.override']} : ${texts['sending.conventional']}`).click();
  await button(`${texts['ps.back']} : ${texts['sending.conventional']}`).click();

  await page.getByRole('tab', { name: 'Changes' }).click();
  await folder.write('new.txt', 'x');
  await button('Projects').click();
  await page.getByText(await realpath(folder.project), { exact: true }).waitFor();
  // The command fails: only the private side leaves, and it is said.
  await button('Send my shop').click();
  await expect.poll(() => last(home), { timeout: 45_000 }).toBe('chore: work on my shop');
  await page
    .getByText(/my shop: the send did not succeed/)
    .first()
    .waitFor({ state: 'attached' });
  expect(await okGit(site.folder(), 'for-each-ref')).toBe('');
});

it('tells where a file goes, checks the protections and keeps a person for each account', async () => {
  const test = await launchApp();
  const { page, home, site } = test;
  await addShop(test);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Files' }).click();
  const names = page.getByLabel(texts['files.forbidden'], { exact: true });
  await names.fill('*.memo\n*');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await save.nth(1).click();
  await expect.poll(() => names.getAttribute('aria-invalid')).toBe('true');
  await names.fill('*.memo');
  await save.nth(1).click();
  await expect.poll(async () => (await saved(test))['forbidden']).toEqual(['*.memo']);
  await page.getByLabel(texts['explain.path'], { exact: true }).fill('config/.env.local');
  await page.getByRole('button', { name: texts['explain.test'] }).click();
  await page.getByText(texts['explain.stays'], { exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Security' }).click();
  await page.getByRole('button', { name: texts['security.check.now'] }).click();
  await page.getByText(texts['security.state.intact']).waitFor();
  await page.getByRole('tab', { name: 'Accounts' }).click();
  await page.getByRole('button', { name: texts['accounts.identity.change'] }).last().click();
  await page.getByLabel(texts['settings.identity.name'], { exact: true }).fill('Outside');
  await page
    .getByLabel(texts['settings.identity.email'], { exact: true })
    .fill('o@example.invalid');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText(/Outside/).waitFor();
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('button', { name: 'Open my shop' }).click();
  await sendAs(test, 'x');
  await page.getByRole('status', { name: 'Result of the send' }).waitFor();
  const author = (forge: typeof home): Promise<string> =>
    okGit(forge.folder(), 'log', '-1', '--format=%an', 'main');
  expect(await author(site)).toBe('Outside');
  expect(await author(home)).not.toBe('Outside');
});
