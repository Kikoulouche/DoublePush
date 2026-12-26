import AxeBuilder from '@axe-core/playwright';
import type { Page } from 'playwright-core';
import { expect, it } from 'vitest';
import { addShop, connectAccounts, launchApp, sendAs } from '../helpers/app';
import { FAKE } from '../helpers/secrets';

/** Nothing wrong for the accessibility rules, and nothing that overflows. */
async function check(page: Page, name: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .setLegacyMode()
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  const found = violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html ?? ''}`);
  expect(found, name).toEqual([]);
  const overflow = await page.evaluate(() => {
    interface Box {
      scrollWidth: number;
      clientWidth: number;
      scrollHeight: number;
      clientHeight: number;
    }
    const { document } = globalThis as unknown as {
      document: { querySelector: (name: string) => Box | null };
    };
    const [main, whole] = [document.querySelector('main'), document.querySelector('html')];
    if (!main || !whole) throw new Error('No page.');
    // The content scrolls in its place: a second scrollbar would appear around the window.
    return Math.max(main.scrollWidth - main.clientWidth, whole.scrollHeight - whole.clientHeight);
  });
  expect(overflow, `${name}: overflow`).toBeLessThanOrEqual(0);
}

it.each([
  ['petrole', 'normal'],
  ['brume', 'larger'],
  ['contraste', 'normal'],
])('every screen is accessible (%s, %s)', async (theme, textSize) => {
  const test = await launchApp({ settings: { theme, textSize, mode: 'advanced' } });
  const { page, folder, app } = test;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  // The smallest window, where everything is tight.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(720, 520);
  });
  await page.getByText('No project yet').waitFor();
  await check(page, 'no project');
  await addShop(test);
  await check(page, 'to send');
  await sendAs(test, 'First version');
  await page.getByRole('status', { name: 'Result of the send' }).waitFor();
  await check(page, 'sent');
  await folder.write(`a-very-long-name-${'x'.repeat(120)}.js`, `'${FAKE.github}'\n`);
  await button('Refresh').click();
  await page.getByText('The public send is blocked').waitFor();
  await check(page, 'blocked');
  await button('False alarm').click();
  await check(page, 'dialog');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  for (const tab of ['Private files', 'History', 'Settings']) {
    await page.getByRole('tab', { name: tab }).click();
    await page.waitForTimeout(300);
    await check(page, tab);
  }
  await button('Projects').click();
  await button('Open my shop').waitFor();
  await check(page, 'projects');
  await button('Journal').click();
  await page.getByText('Project added').waitFor();
  await check(page, 'journal');
  await button('Settings').click();
  await button('Connect an account').click();
  await check(page, 'settings');
});

it('works with the keyboard alone', async () => {
  const test = await launchApp();
  const { page } = test;
  await addShop(test);
  const focused = (): Promise<string> =>
    page.evaluate(() => {
      const { document } = globalThis as unknown as {
        document: { activeElement: { textContent: string; ariaLabel: string | null } | null };
      };
      return document.activeElement?.textContent ?? '';
    });
  const reach = async (name: string): Promise<void> => {
    for (let step = 0; step < 40; step += 1) {
      if ((await focused()) === name) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`${name} cannot be reached with Tab.`);
  };
  // A new page starts at its title.
  expect(await focused()).toBe('my shop');
  await reach('Changes');
  await page.keyboard.press('ArrowRight');
  expect(await focused()).toBe('Private files');
  await page.getByText('.env').waitFor();
  await page.keyboard.press('End');
  expect(await focused()).toBe('Settings');
  await reach('Remove this project');
  const outline = await page.evaluate(() => {
    const { document, getComputedStyle } = globalThis as unknown as {
      document: { activeElement: object };
      getComputedStyle: (element: object) => { outlineStyle: string; outlineWidth: string };
    };
    const { outlineStyle, outlineWidth } = getComputedStyle(document.activeElement);
    return `${outlineStyle} ${outlineWidth}`;
  });
  expect(outline).toBe('solid 2px');
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  // The focus comes back where it was.
  expect(await focused()).toBe('Remove this project');
  await page.keyboard.press('Home');
  await page.getByRole('button', { name: 'Projects', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Projects' }).waitFor();
  expect(await focused()).toBe('Projects');
});

it('the assistant and the addition of a project are accessible', async () => {
  const test = await launchApp({ welcomed: false });
  const { page, home, folder } = test;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.getByRole('heading', { name: 'Language and appearance' }).waitFor();
  await check(page, 'appearance');
  await button('Continue').click();
  await check(page, 'git');
  await button('Continue').click();
  await page.getByLabel('Address of the site').fill(home.url);
  await page.getByLabel('Access token').fill('wrong');
  await page.getByRole('button', { name: /^Connect/ }).click();
  await page.getByRole('alert').waitFor();
  await check(page, 'refused account');
  await button('Later').click();
  await button('Later').click();
  await check(page, 'end');
  await connectAccounts(test);
  await test.chooses(folder.project);
  await button('Add a project').click();
  await check(page, 'choose');
  await button('Choose a folder').click();
  await page.getByLabel('Repository', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Another address').check();
  await page.getByText('Create a repository').click();
  await check(page, 'destinations');
  await page.getByLabel('None for now').check();
  await button('Continue').click();
  await button('Add this project').waitFor();
  await check(page, 'summary');
  await button('Add this project').click();
  await page.getByRole('tab', { name: 'Settings' }).click();
  await button('Add a public repository').click();
  await page.getByText('Where should the clean version go?').waitFor();
  await check(page, 'connect');
});
