import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import type { Bridge } from '../../src/app/shared/contract';
import { LANGUAGE_CODES, translate, type Language, type TextKey } from '../../src/i18n';
import { addShop, launchApp, sendAs, type TestApp } from '../helpers/app';
import { FAKE } from '../helpers/secrets';

const target = (name: string): string =>
  fileURLToPath(new URL(`../../docs/images/${name}.png`, import.meta.url));

const inLanguage = async ({ page }: TestApp, language: Language): Promise<void> => {
  await page.evaluate(
    (wanted) =>
      (globalThis as unknown as { doublepush: Bridge }).doublepush.call('app.settings', {
        language: wanted,
      }),
    language,
  );
  await page.reload();
};

it.each(LANGUAGE_CODES)('makes the pictures: %s', async (language) => {
  const t = (key: TextKey, values = {}): string => translate(language, key, values);
  const test = await launchApp({
    settings: { identity: { name: 'Camille', email: 'camille@example.invalid' } },
  });
  const { page, folder } = test;
  await test.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1100, 760);
  });
  const picture = async (name: string): Promise<void> => {
    await page.mouse.move(0, 0);
    // The temporary folder of the test means nothing to a reader.
    await page
      .locator('main p.font-mono')
      .first()
      .evaluate((element) => {
        (element as unknown as { textContent: string }).textContent = '~/Projects/my shop';
      });
    await page.waitForTimeout(400);
    await page.screenshot({ path: target(`${name}.${language}`) });
  };
  await addShop(test);
  await sendAs(test, 'First version');
  await page.getByRole('status', { name: 'Result of the send' }).waitFor();

  await folder.write(
    '.env',
    `DATABASE_PASSWORD=${FAKE.envValue}\nMAIL_HOST=mail.example.invalid\n`,
  );
  await folder.write('src/app.js', 'export const start = () => "Welcome to the shop";\n');
  await folder.write('src/basket.js', 'export const basket = [];\n');
  await folder.write('README.md', '# Shop\n');
  await inLanguage(test, language);
  await page.getByRole('button', { name: t('projects.open', { name: 'my shop' }) }).click();
  await page.getByText('basket.js').first().waitFor();
  await page
    .getByLabel(t('changes.message'))
    .fill(language === 'fr' ? 'Ajout du panier' : 'Add the basket');
  await picture('preview');

  await folder.write('src/mail.js', `const key = '${FAKE.stripe}';\n`);
  await page.getByRole('button', { name: t('common.refresh') }).click();
  await page.getByText('mail.js').first().waitFor();
  await page.waitForTimeout(300);
  await picture('blocked');
});
