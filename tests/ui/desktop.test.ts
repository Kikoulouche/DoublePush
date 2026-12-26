import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { expect, it } from 'vitest';
import type { Bridge } from '../../src/app/shared/contract';
import texts from '../../src/i18n/en.json';
import { addShop, check, launchApp, type TestApp, small } from '../helpers/app';
import { okGit, temporaryDirectory } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const tab = (page: Page, name: string): Promise<void> =>
  page.getByRole('tab', { name, exact: true }).click();
/** A second project, added through the same functions as the first one. */
async function addSecond(test: TestApp): Promise<void> {
  const { page, home, folder } = test;
  await home.create('blog', true);
  const second = path.join(folder.directory, 'blog');
  await mkdir(second);
  await writeFile(path.join(second, 'index.html'), 'hello\n');
  await test.chooses(second);
  await button(page, 'Projects').click();
  await button(page, 'Add a project').click();
  await button(page, 'Choose a folder').click();
  await page.getByLabel('Repository', { exact: true }).selectOption({ label: 'me/blog (empty)' });
  await button(page, 'Continue').click();
  await button(page, 'Add this project').click();
  await page.getByRole('tab', { name: 'Changes' }).waitFor();
}

it('sends several projects at once, and one that is blocked stops nothing', async () => {
  const test = await launchApp({ settings: { theme: 'contraste', textSize: 'larger' } });
  const { page, home, site, folder } = test;
  await small(test);
  await addShop(test);
  await addSecond(test);
  await folder.write('src/app.js', FAKE.envValue);
  await button(page, 'Projects').click();
  await button(page, texts['group.title']).click();
  await button(page, 'Send 2 projects').waitFor();
  await page.locator('summary', { hasText: 'blog' }).click();
  await page.getByText('index.html').waitFor();
  await check(page, 'several projects');
  await page.getByLabel('my shop', { exact: true }).uncheck();
  await button(page, 'Send 1 project').waitFor();
  await page.getByLabel('my shop', { exact: true }).check();
  await page.getByLabel(texts['group.message'], { exact: true }).fill('Everything');
  await button(page, 'Send 2 projects').click();
  await page.getByText(texts['group.state.sent'], { exact: true }).waitFor();
  await page.getByText(texts['group.state.problem'], { exact: true }).waitFor();
  await button(page, 'Send 1 project').waitFor();
  await check(page, 'after several projects');
  for (const name of ['shop', 'blog'])
    expect(await okGit(home.folder(name), 'log', '-1', '--format=%s', 'main')).toContain(
      'Everything',
    );
  expect(await okGit(site.folder(), 'for-each-ref')).toBe('');

  // What the icon and the notifications do.
  const id = await page.evaluate(async () => {
    const { doublepush } = globalThis as unknown as { doublepush: Bridge };
    const answer = (await doublepush.call('projects.list', undefined)) as {
      ok: { id: string; name: string }[];
    };
    return answer.ok.find(({ name }) => name === 'blog')?.id;
  });
  await test.app.evaluate(
    ({ BrowserWindow }, project) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('doublepush:open', project);
    },
    { id, name: 'blog' },
  );
  await page.getByRole('heading', { name: 'blog', level: 1 }).waitFor();
});

/** The answer of a desktop that shows icons near the clock. */
async function withNotificationArea(): Promise<Record<string, string>> {
  const programs = await temporaryDirectory();
  await writeFile(path.join(programs, 'busctl'), '#!/bin/sh\necho "b true"\n');
  await chmod(path.join(programs, 'busctl'), 0o755);
  return { PATH: `${programs}:${process.env['PATH'] ?? ''}` };
}

it.skipIf(process.platform !== 'linux')('starts with the session without showing up', async () => {
  const args = ['--at-login'];
  const settings = { launchAtLogin: true };
  const env = await withNotificationArea();
  const [hidden, reachable] = await Promise.all([
    launchApp({ args, settings, env, windowless: true }),
    // Nothing shows the icon: the window must stay within reach.
    launchApp({ args, settings }),
  ]);
  const count = (): Promise<number> =>
    hidden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  await hidden.app.evaluate(({ app }) => app.whenReady());
  await new Promise((resolve) => setTimeout(resolve, 2000));
  expect(await count()).toBe(0);
  await hidden.app.evaluate(({ app }) => {
    app.emit('second-instance');
  });
  const page = await hidden.app.firstWindow();
  await page.getByText('No project yet').waitFor();
  await reachable.page.getByText('No project yet').waitFor();
});

it.skipIf(process.platform !== 'linux')(
  'stays near the clock when its window is closed',
  async () => {
    const programs = await temporaryDirectory();
    // What a desktop that shows such icons answers.
    await writeFile(path.join(programs, 'busctl'), '#!/bin/sh\necho "b true"\n');
    await chmod(path.join(programs, 'busctl'), 0o755);
    const test = await launchApp({
      env: { PATH: `${programs}:${process.env['PATH'] ?? ''}` },
      settings: { closeToTray: true },
    });
    const { app, page } = test;
    const visible = (): Promise<boolean[]> =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((item) => item.isVisible()),
      );
    await page.getByText('No project yet').waitFor();
    await expect.poll(visible).toEqual([true]);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.close();
    });
    await expect.poll(visible).toEqual([false]);
    // Started again by the user: the same window comes back.
    await app.evaluate(({ app: electron }) => {
      electron.emit('second-instance');
    });
    await expect.poll(visible).toEqual([true]);

    await button(page, 'Settings').click();
    await tab(page, texts['settings.section.application']);
    const entry = path.join(test.configDirectory, '..', 'autostart', 'doublepush.desktop');
    await page.getByLabel(texts['desktop.login'], { exact: true }).check();
    await expect.poll(() => readFile(entry, 'utf8').catch(() => '')).toContain('--at-login');
    await page.getByLabel(texts['desktop.login'], { exact: true }).uncheck();
    await expect.poll(() => readFile(entry, 'utf8').catch(() => 'gone')).toBe('gone');
    await page.getByLabel(texts['desktop.tray'], { exact: true }).uncheck();
    await expect
      .poll(() => page.getByLabel(texts['desktop.close'], { exact: true }).count())
      .toBe(0);
    // Without its icon, nothing could bring it back: closing is closing.
    const closed = app.waitForEvent('close');
    await page.waitForTimeout(500);
    await app
      .evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.close();
      })
      .catch(() => undefined);
    await closed;
  },
);
