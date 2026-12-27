import AxeBuilder from '@axe-core/playwright';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { expect, onTestFinished } from 'vitest';
import type { Bridge } from '../../src/app/shared/contract';
import { startForge, type Forge } from './forge';
import { createFolder, type Folder } from './folder';

// Without a "\\" at the end: on Windows, it would escape the quote that follows.
const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const electron = createRequire(import.meta.url)('electron') as string;

/** The real application, in folders of its own, with two hosting services. */
export interface TestApp {
  folder: Folder;
  home: Forge;
  site: Forge;
  app: ElectronApplication;
  page: Page;
  dataDirectory: string;
  configDirectory: string;
  /** The folder the system would have returned. */
  chooses: (folder: string) => Promise<void>;
  /** Closes the application, and starts it again with the same folders. */
  restart: () => Promise<void>;
}

export interface AppOptions {
  create?: () => Promise<Folder>;
  /** Skips the first-run assistant. */
  welcomed?: boolean;
  settings?: object;
  env?: Record<string, string>;
  args?: string[];
  /** Starts without showing any window: there is no page to drive yet. */
  windowless?: boolean;
}

export async function launchApp(options: AppOptions = {}): Promise<TestApp> {
  const folder = await (options.create ?? createFolder)();
  const home = await startForge(folder.directory, 'forgejo');
  const site = await startForge(folder.directory, 'forgejo-public');
  await home.create('shop', true);
  await site.create('shop-public', false);

  const base = path.join(folder.directory, 'user');
  const windows = process.platform === 'win32';
  const dataDirectory = path.join(base, windows ? 'DoublePush' : 'data/doublepush');
  const configDirectory = windows
    ? path.join(dataDirectory, 'config')
    : path.join(base, 'config/doublepush');
  await mkdir(configDirectory, { recursive: true });
  if (options.welcomed !== false || options.settings) {
    const settings = {
      version: 1,
      language: 'en',
      theme: 'petrole',
      mode: 'simple',
      textSize: 'normal',
      identity: null,
      welcomed: options.welcomed ?? true,
      groups: {},
      ...options.settings,
    };
    await writeFile(path.join(configDirectory, 'reglages.json'), JSON.stringify(settings));
  }

  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) if (value) env[name] = value;
  Object.assign(env, {
    XDG_DATA_HOME: path.join(base, 'data'),
    XDG_CONFIG_HOME: path.join(base, 'config'),
    LOCALAPPDATA: base,
    // The language of the machine that runs the tests does not matter.
    LANG: 'en_US.UTF-8',
    LANGUAGE: 'en_US',
    LC_ALL: '',
    ...options.env,
  });

  const start = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    const app = await _electron.launch({
      executablePath: electron,
      args: [...(options.args ?? []), ROOT],
      // As for the user: DoublePush does not start without it.
      chromiumSandbox: true,
      env,
    });
    if (options.windowless) return { app, page: undefined as unknown as Page };
    const page = await app.firstWindow();
    // Adding a project or sending starts many programs, which is slow on Windows and on GitHub.
    page.setDefaultTimeout(process.platform === 'win32' || process.env['CI'] ? 45_000 : 10_000);
    return { app, page };
  };
  const test: TestApp = {
    folder,
    home,
    site,
    ...(await start()),
    dataDirectory,
    configDirectory,
    chooses: (chosen) =>
      test.app.evaluate(({ dialog }, target) => {
        dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [target] });
      }, chosen),
    restart: async () => {
      await test.app.close();
      Object.assign(test, await start());
    },
  };
  onTestFinished(async ({ task }) => {
    if (task.result?.state === 'fail' && !options.windowless) {
      const shown = await test.page.innerText('body', { timeout: 5000 }).catch(String);
      console.error(`What the window showed:\n${shown.slice(0, 1500)}`);
    }
    await test.app.close().catch(() => undefined);
  });
  return test;
}

/** Connects both services, as the settings page does. */
export async function connectAccounts({ page, home, site }: TestApp): Promise<void> {
  await page.evaluate(
    async (accounts) => {
      for (const { url, token } of accounts) {
        const account = { kind: 'forgejo', url, token, allowInsecure: true, authority: null };
        const answer = (await (globalThis as unknown as { doublepush: Bridge }).doublepush.call(
          'accounts.add',
          account,
        )) as object;
        if ('failure' in answer) throw new Error(JSON.stringify(answer));
      }
    },
    [home, site].map(({ url, token }) => ({ url, token })),
  );
}

/** Adds the project with the interface, up to its page. */
export async function addShop(test: TestApp): Promise<void> {
  const { page } = test;
  await connectAccounts(test);
  await test.chooses(test.folder.project);
  await page.getByRole('button', { name: 'Add a project' }).click();
  await page.getByRole('button', { name: 'Choose a folder' }).click();
  const ours = page.getByLabel('A repository of one of my accounts');
  await page.getByLabel('Repository', { exact: true }).selectOption({ label: 'me/shop (empty)' });
  await ours.check();
  const account = page.getByLabel('Account', { exact: true }).nth(1);
  await account.selectOption({ label: `me, ${test.site.url}` });
  await page
    .getByLabel('Repository', { exact: true })
    .nth(1)
    .selectOption({ label: 'me/shop-public (Public, empty)' });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Add this project' }).click();
  await page.getByRole('tab', { name: 'Changes' }).waitFor();
}

export async function sendAs(test: TestApp, message: string): Promise<void> {
  await test.page.getByLabel('Describe what changed').fill(message);
  await test.page.getByRole('button', { name: 'Send everything' }).click();
}

/** Nothing wrong for the accessibility rules, and nothing that overflows. */
export async function check(page: Page, name: string): Promise<void> {
  // A button that is changing its colour has, for an instant, one that nobody reads.
  await page.evaluate(() =>
    Promise.allSettled(
      (
        globalThis as unknown as {
          document: { getAnimations: () => { finished: Promise<unknown> }[] };
        }
      ).document
        .getAnimations()
        .map(({ finished }) => finished),
    ),
  );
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

/** The smallest window there can be. */
export const small = ({ app }: TestApp): Promise<void> =>
  app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(720, 520);
  });
