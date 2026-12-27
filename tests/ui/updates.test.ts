import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { UpdateView } from '../../src/app/shared/contract';
import texts from '../../src/i18n/en.json';
import { check, launchApp, small, type TestApp } from '../helpers/app';

/** What the application would say. No server is asked: see tests/packages for the real thing. */
const say = ({ app }: TestApp, change: Partial<UpdateView>): Promise<void> => {
  const view: UpdateView = {
    kind: 'appimage',
    checking: false,
    checkedAt: Date.UTC(2026, 0, 2),
    failure: null,
    found: null,
    ...change,
  };
  return app.evaluate(({ BrowserWindow }, next) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('doublepush:update', next);
  }, view);
};

const found: NonNullable<UpdateView['found']> = {
  version: '1.2.0',
  notes: Array.from({ length: 40 }, (_, at) => `- Change ${at} <img src=x>`).join('\n'),
  size: 117_000_000,
  byHand: false,
  ignored: false,
  state: 'found',
  progress: 0,
};

it('says that a version is there, and what to do with it', async () => {
  const test = await launchApp({ settings: { theme: 'contraste', textSize: 'larger' } });
  const { page } = test;
  await small(test);
  const nav = page.getByRole('navigation', { name: texts['nav.main'] });
  await page.getByRole('heading', { name: 'Projects', level: 1 }).waitFor();
  await say(test, { found });
  await check(page, 'a version is there');
  await nav.getByRole('button', { name: 'Version 1.2.0' }).click();
  await page
    .getByRole('tab', { name: texts['settings.section.updates'], selected: true })
    .waitFor();
  await say(test, { found });
  await page.getByRole('button', { name: 'Download (117' }).waitFor();
  await page.getByText('<img src=x>').first().waitFor();
  await check(page, 'found');
  await say(test, { found: { ...found, state: 'downloading', progress: 0.42 } });
  await page.getByText('42%').waitFor();
  await check(page, 'downloading');
  await say(test, { found: { ...found, state: 'ready' } });
  await page.getByRole('button', { name: texts['updates.restart'] }).waitFor();
  await check(page, 'ready');
  const byHand = { ...found, byHand: true };
  for (const [kind, text] of [
    ['deb', 'sudo apt install ./DoublePush-1.2.0-amd64.deb'],
    ['rpm', 'sudo dnf install ./DoublePush-1.2.0-x86_64.rpm'],
    ['pacman', 'sudo pacman -U ./DoublePush-1.2.0-x64.pkg.tar.zst'],
    ['aur', 'yay -S doublepush-bin'],
    ['portable', texts['updates.byHand.portable']],
  ] as const) {
    await say(test, { kind, found: byHand });
    await page.getByText(text).waitFor();
    await check(page, kind);
  }
  await page.getByText(texts['updates.mode.automatic.managed']).waitFor({ state: 'detached' });
  await say(test, { found: null, failure: { code: 'update-corrupt', message: 'x' } });
  await page.getByText(texts['error.update-corrupt.what']).waitFor();
  await say(test, { found: { ...found, ignored: true } });
  await page.getByRole('button', { name: texts['updates.unignore'] }).waitFor();
  expect(await nav.getByRole('button').count()).toBe(3);

  await page.getByLabel(texts['updates.mode.automatic'], { exact: true }).check();
  await page.getByLabel(texts['updates.channel.beta'], { exact: true }).check();
  const saved = path.join(test.configDirectory, 'reglages.json');
  await expect.poll(() => readFile(saved, 'utf8'), { timeout: 10_000 }).toMatch(/"beta"/);
  await test.restart();
  await test.page.getByRole('button', { name: 'Settings' }).click();
  await test.page.getByRole('tab', { name: texts['settings.section.updates'] }).click();
  expect(
    await test.page.getByLabel(texts['updates.mode.automatic'], { exact: true }).isChecked(),
  ).toBe(true);
  expect(
    await test.page.getByLabel(texts['updates.channel.beta'], { exact: true }).isChecked(),
  ).toBe(true);
});
