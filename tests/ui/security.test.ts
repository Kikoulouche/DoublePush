import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, onTestFinished, vi } from 'vitest';
import { connectAccounts, launchApp } from '../helpers/app';
import { temporaryDirectory } from '../helpers/sandbox';

it('gives the page nothing but its three functions', async () => {
  const { page, app, home } = await launchApp();
  const outside = home.url;
  const seen = await page.evaluate(async (address) => {
    const scope = globalThis as unknown as Record<string, unknown>;
    const attempt = async (operation: () => Promise<unknown>): Promise<string> => {
      try {
        await operation();
        return 'allowed';
      } catch {
        return 'refused';
      }
    };
    return {
      names: ['require', 'process', 'module', 'Buffer', 'electron'].filter((name) => name in scope),
      bridge: Object.keys(scope['doublepush'] as object).sort(),
      network: await attempt(() => fetch(address, { mode: 'no-cors' })),
      // Later, because what Playwright runs itself is allowed to.
      evaluation: await attempt(
        () =>
          new Promise((resolve, reject) => {
            setTimeout(() => {
              try {
                resolve((0, eval)('1'));
              } catch (error) {
                reject(new Error(String(error)));
              }
            }, 50);
          }),
      ),
      read: await attempt(() =>
        (
          scope['navigator'] as { clipboard: { readText: () => Promise<string> } }
        ).clipboard.readText(),
      ),
    };
  }, outside);
  expect(seen).toEqual({
    names: [],
    bridge: ['call', 'onOpen', 'onStep', 'onUpdate'],
    network: 'refused',
    evaluation: 'refused',
    read: 'refused',
  });
  expect(home.requests).toEqual([]);

  // Neither a new window, nor another page.
  const before = page.url();
  await page.evaluate((address) => {
    const { document, open } = globalThis as unknown as {
      document: { createElement: (name: string) => { href: string; click: () => void } };
      open: (address: string) => unknown;
    };
    open(address);
    const link = document.createElement('a');
    link.href = address;
    link.click();
  }, outside);
  await page.waitForTimeout(500);
  expect(page.url()).toBe(before);
  expect(home.requests).toEqual([]);

  const windows = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => {
      const { contextIsolation, sandbox, nodeIntegration, webSecurity } = (
        window.webContents as unknown as {
          getLastWebPreferences: () => Electron.WebPreferences;
        }
      ).getLastWebPreferences();
      return { contextIsolation, sandbox, nodeIntegration, webSecurity };
    }),
  );
  expect(windows).toEqual([
    { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  ]);
  const answer = await page.evaluate(() =>
    (
      globalThis as unknown as { doublepush: { call: (method: string) => Promise<unknown> } }
    ).doublepush.call('constructor'),
  );
  expect(answer).toMatchObject({ failure: { code: 'invalid-input' } });
});

it.runIf(process.platform === 'linux')('keeps the tokens in the keyring', async () => {
  // A bus and a keyring for this test only: never those of the user.
  const directory = await temporaryDirectory();
  await mkdir(path.join(directory, 'keyrings'));
  const start = (command: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess => {
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'ignore'] });
    onTestFinished(() => {
      child.kill();
    });
    return child;
  };
  const config = fileURLToPath(new URL('../../scripts/private-bus.conf', import.meta.url));
  const bus = start(
    'dbus-daemon',
    [`--config-file=${config}`, '--nofork', '--print-address'],
    process.env,
  );
  const [address] = (await once(bus.stdout ?? bus, 'data')) as [Buffer];
  const DBUS_SESSION_BUS_ADDRESS = address.toString().trim();
  const env = { ...process.env, DBUS_SESSION_BUS_ADDRESS };
  start('gnome-keyring-daemon', ['--foreground', '--unlock', '--components=secrets'], {
    ...env,
    XDG_DATA_HOME: directory,
    XDG_RUNTIME_DIR: directory,
  }).stdin?.end('test');
  await vi.waitFor(
    async () => {
      const { stdout } = await promisify(execFile)(
        'dbus-send',
        [
          '--session',
          '--print-reply',
          '--dest=org.freedesktop.DBus',
          '/org/freedesktop/DBus',
          'org.freedesktop.DBus.NameHasOwner',
          'string:org.freedesktop.secrets',
        ],
        { env },
      );
      expect(stdout).toContain('true');
    },
    { timeout: 5000, interval: 100 },
  );

  const test = await launchApp({ env: { DBUS_SESSION_BUS_ADDRESS } });
  await connectAccounts(test);
  const file = path.join(test.configDirectory, 'jetons.json');
  const saved = JSON.parse(await readFile(file, 'utf8')) as { tokens: Record<string, string> };
  const tokens = Object.values(saved.tokens).map((token) => Buffer.from(token, 'base64'));
  expect(tokens).toHaveLength(2);
  for (const token of tokens) {
    expect(token.toString('latin1', 0, 3)).toBe('v11');
    expect(token.toString('latin1')).not.toContain('fake-token');
  }
  expect((await stat(file)).mode & 0o077).toBe(0);
  await test.restart();
  await test.page.getByRole('button', { name: 'Settings' }).click();
  await test.page.getByRole('tab', { name: 'Accounts' }).click();
  await test.page.getByRole('button', { name: 'Test' }).first().click();
  await test.page.getByRole('status').getByText('me').waitFor();
});
