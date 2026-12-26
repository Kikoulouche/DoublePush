import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { expect, it } from 'vitest';
import texts from '../../src/i18n/en.json';
import { DEFAULTS } from '../../src/app/shared/settings';
import { addShop, check, launchApp, sendAs, small } from '../helpers/app';
import { DATABASE_PASSWORD, installFakeDatabase } from '../helpers/dump';
import { startOllama } from '../helpers/ollama';
import { okGit, temporaryDirectory } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const tab = (page: Page, name: string): Promise<void> =>
  page.getByRole('tab', { name, exact: true }).click();
const inDialog = (page: Page, name: string): Promise<void> =>
  page.getByRole('dialog').getByRole('button', { name, exact: true }).click();

it('restores a file, and writes a .env.example', async () => {
  const test = await launchApp();
  const { page, folder } = test;
  await addShop(test);
  await sendAs(test, 'First');
  await page.getByText(texts['result.sent']).first().waitFor();
  await folder.write('.env', 'API_SECRET=never-sent-99\n');

  await tab(page, 'Private files');
  await page.getByText(texts['envExample.title']).waitFor();
  await check(page, 'private files');
  await button(page, `${texts['envExample.create']} : .env.example`).click();
  await check(page, 'example');
  expect(await page.getByRole('dialog').locator('pre').textContent()).toBe('API_SECRET=\n');
  await inDialog(page, texts['envExample.create']);
  await page.getByText(texts['envExample.title']).waitFor({ state: 'detached' });
  expect(await readFile(path.join(folder.project, '.env.example'), 'utf8')).toBe('API_SECRET=\n');

  await button(page, `${texts['restore.open']} : .env`).click();
  const dialog = page.getByRole('dialog');
  expect(await dialog.getByRole('button', { name: texts['restore.confirm'] }).isDisabled()).toBe(
    true,
  );
  await dialog.getByRole('radio').first().check();
  await check(page, 'versions of a file');
  await inDialog(page, texts['restore.confirm']);
  await page.getByText(/^\.env: restored\. The version it replaced/).waitFor();
  expect(await readFile(path.join(folder.project, '.env'), 'utf8')).toContain(FAKE.envValue);

  await tab(page, 'History');
  await button(page, `${texts['restore.files']} : First`).click();
  await button(page, `${texts['restore.open']} : src/app.js`).waitFor();
  await check(page, 'files of a version');
});

it('creates a version, drafts its page, then publishes it', async () => {
  const test = await launchApp({ settings: { theme: 'brume', textSize: 'larger' } });
  const { page, folder, site, home } = test;
  await small(test);
  await addShop(test);
  await tab(page, 'Versions');
  await page.getByText(texts['versions.unsent']).waitFor();
  await tab(page, 'Changes');
  await sendAs(test, 'feat: a shop');
  await page.getByText(texts['result.sent']).first().waitFor();
  await tab(page, 'Versions');
  await button(page, texts['versions.create']).waitFor();
  await check(page, 'new version');
  await button(page, texts['versions.create']).click();
  await check(page, 'confirm the version');
  await inDialog(page, texts['versions.create']);
  await page.getByText(texts['versions.done']).waitFor();
  for (const forge of [home, site])
    expect((await okGit(forge.folder(), 'tag', '--list')).trim()).toBe('v0.1.0');

  const built = path.join(folder.directory, 'shop.bin');
  await writeFile(built, Buffer.from([0, 1, 2]));
  await test.chooses(built);
  await button(page, texts['versions.files.add']).click();
  const create = button(page, texts['versions.draft']);
  await page.getByLabel(/^I checked shop\.bin/).waitFor();
  expect(await create.isDisabled()).toBe(true);
  await check(page, 'draft');
  await page.getByLabel(/^I checked shop\.bin/).check();
  const notes = page.getByLabel(texts['versions.notes'], { exact: true });
  expect(await notes.inputValue()).toContain('a shop');
  await notes.fill(`The key is ${FAKE.envValue}`);
  await create.click();
  await page.getByText(texts['versions.blocked']).waitFor();
  expect(site.releases).toEqual([]);
  await notes.fill('- a shop');
  await create.click();
  await page.getByRole('heading', { name: 'Draft of v0.1.0' }).waitFor();
  expect(site.releases).toMatchObject([{ draft: true, assets: [{ name: 'shop.bin' }] }]);
  await check(page, 'publish');
  await button(page, texts['versions.publish']).click();
  expect(site.releases[0]?.draft).toBe(true);
  await inDialog(page, texts['versions.publish']);
  await page.getByText(texts['versions.isPublic'], { exact: true }).waitFor();
  expect(site.releases[0]).toMatchObject({ draft: false, body: '- a shop' });
  await check(page, 'published');
});

it('proposes a message with a local AI', async () => {
  const ollama = await startOllama();
  const test = await launchApp();
  const { page } = test;
  await addShop(test);
  expect(await button(page, texts['ai.message']).count()).toBe(0);
  await button(page, 'Settings').click();
  await tab(page, texts['settings.section.ai']);
  await page.getByLabel(texts['ai.enabled'], { exact: true }).check();
  const address = page.getByLabel(texts['ai.url'], { exact: true });
  const save = button(page, 'Save');
  await address.fill('http://ai.example.invalid:11434');
  await save.click();
  await check(page, 'another machine');
  await inDialog(page, 'Cancel');
  expect(await address.inputValue()).toBe(DEFAULTS.ai.url);
  await address.fill(ollama.url);
  await save.click();
  await button(page, texts['ai.models']).click();
  await page.getByLabel(texts['ai.model'], { exact: true }).selectOption('small:1b');
  await check(page, 'AI settings');

  await button(page, 'Projects').click();
  await button(page, 'Open my shop').click();
  await button(page, texts['ai.message']).click();
  const field = page.getByLabel('Describe what changed');
  await expect.poll(() => field.inputValue()).toBe('Add a cart');
  // Only a proposal: nothing has left.
  expect(await okGit(test.site.folder(), 'for-each-ref')).toBe('');
  expect(ollama.received.join('\n')).not.toContain(FAKE.envValue);
});

it.skipIf(process.platform === 'win32')('exports the database with each private send', async () => {
  const programs = await installFakeDatabase(await temporaryDirectory());
  const test = await launchApp({ settings: { theme: 'contraste', textSize: 'large' } });
  const { page, folder, home, site } = test;
  await small(test);
  await folder.write(
    '.env',
    `DB_DATABASE=shop\nDB_USERNAME=app\nDB_PASSWORD=${DATABASE_PASSWORD}\n`,
  );
  await addShop(test);
  await tab(page, 'Settings');
  await page.getByText(texts['db.warning']).waitFor();
  await button(page, texts['db.env']).click();
  const main = page.getByRole('main');
  expect(await page.getByLabel(texts['db.database'], { exact: true }).inputValue()).toBe('shop');
  expect(await main.innerHTML()).not.toContain(DATABASE_PASSWORD);
  await check(page, 'database form');
  const form = page.locator('form', {
    has: page.getByLabel(texts['db.database'], { exact: true }),
  });
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await button(page, texts['db.export']).click();
  await page.getByText('.doublepush/base/shop.sql').waitFor();
  await check(page, 'database');

  await button(page, `${texts['db.restore']} : .doublepush/base/shop.sql`).click();
  const restore = page.getByRole('dialog').getByRole('button', { name: texts['db.restore'] });
  expect(await restore.isDisabled()).toBe(true);
  await page.getByLabel('Type shop to confirm').fill('shop');
  await check(page, 'restore the database');
  await restore.click();
  await page.getByText('The shop database is restored.').waitFor();
  expect(await readFile(programs.restored, 'utf8')).toContain('Ada');

  await writeFile(programs.broken, '');
  await tab(page, 'Changes');
  await sendAs(test, 'With the base');
  await page.getByText(texts['error.database-failed.what']).waitFor();
  await check(page, 'export failed');
  expect(await okGit(home.folder(), 'for-each-ref')).toBe('');
  await button(page, texts['db.without']).click();
  await page.getByText(texts['result.sent']).first().waitFor();
  expect(await okGit(home.folder(), 'ls-tree', '-r', '--name-only', 'main')).toContain('shop.sql');
  expect(await okGit(site.folder(), 'ls-tree', '-r', '--name-only', 'main')).not.toContain(
    'shop.sql',
  );
  // New data only, which nobody can know before the export.
  await rm(programs.broken);
  await writeFile(programs.data, "INSERT INTO customers VALUES ('Grace');\n");
  await button(page, 'Refresh').click();
  await button(page, 'Export the shop database').click();
  await button(page, 'Send everything').waitFor();
});
