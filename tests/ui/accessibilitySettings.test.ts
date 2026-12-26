import type { Page } from 'playwright-core';
import { it } from 'vitest';
import texts from '../../src/i18n/en.json';
import { builtIn } from '../../src/app/shared/theme';
import { addShop, check, launchApp, type TestApp } from '../helpers/app';

/** Not a built-in name: a theme of the user, with colours that are readable. */
const custom = { ...builtIn('petrole'), id: '3f0c7f0e-8d0b-4a53-9d8f-0d6a5b1f6f10', nom: 'Mine' };
const LOOKS = [
  { theme: 'petrole', density: 'compact', corners: 'round', columns: ['folder', 'public'] },
  { theme: 'brume', textSize: 'larger', sidebar: 'right', projectsLayout: 'cards' },
  { theme: 'contraste', corners: 'square', font: 'mono' },
  { theme: custom.id, customThemes: [custom], textSize: 'large', font: 'system' },
];

async function small(settings: object): Promise<TestApp> {
  const test = await launchApp({ settings: { mode: 'advanced', ...settings } });
  await test.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(720, 520);
  });
  return test;
}
const press = (page: Page, name: string): Promise<void> =>
  page.getByRole('button', { name, exact: true }).click();

it.each(LOOKS)('the settings are accessible ($theme)', async (look) => {
  const { page } = await small({
    ...look,
    forbidden: ['*.memo'],
    quietHours: { from: '22:00', to: '08:00' },
  });
  await press(page, 'Settings');
  for (const tab of await page.getByRole('tab').allTextContents()) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    await page.waitForTimeout(200);
    await check(page, tab);
  }
  await page.getByRole('tab', { name: 'Appearance' }).click();
  await press(page, texts['theme.create']);
  // Not a colour: explained, and the last valid one stays.
  await page.getByLabel('Public, colour code', { exact: true }).fill('nothing');
  await page.getByText(texts['theme.invalid']).waitFor();
  await check(page, 'theme editor');
  await press(page, 'Cancel');
  await page.getByRole('searchbox').fill('e');
  await page.waitForTimeout(300);
  await check(page, 'search');
});

it.each(LOOKS)('a project with its own settings is accessible ($theme)', async (look) => {
  const test = await small({ ...look, conventional: true, templates: ['Work'], preview: false });
  const { page } = test;
  await addShop(test);
  await check(page, 'changes');
  await page.getByRole('tab', { name: 'Settings' }).click();
  for (const button of await page.getByRole('button', { name: /^Choose for this project/ }).all())
    await button.waitFor();
  while ((await page.getByRole('button', { name: /^Choose for this project/ }).count()) > 0) {
    const left = await page.getByRole('button', { name: /^Choose for this project/ }).count();
    await page
      .getByRole('button', { name: /^Choose for this project/ })
      .first()
      .click();
    await page.waitForFunction((count) => {
      const { document } = globalThis as unknown as {
        document: { querySelectorAll: (name: string) => { length: number } };
      };
      return (
        document.querySelectorAll('button[aria-label^="Choose for this project"]').length < count
      );
    }, left);
  }
  await page.getByLabel(texts['explain.path'], { exact: true }).fill('.env');
  await press(page, texts['explain.test']);
  await page.getByText(texts['explain.stays'], { exact: true }).waitFor();
  await check(page, 'own settings');
  await page.getByLabel(texts['ps.automation.before'], { exact: true }).fill('git status');
  await page
    .getByRole('region', { name: texts['ps.automation'] })
    .getByRole('button', { name: 'Save' })
    .click();
  await page.getByRole('dialog').waitFor();
  await check(page, 'commands');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await press(page, 'Projects');
  await page.getByRole('button', { name: 'Send my shop' }).waitFor();
  await check(page, 'projects');
});
