import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readdir, readFile, symlink } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { onTestFinished } from 'vitest';
import type { Input, Method, Outputs } from '../../src/app/shared/contract';
import type { TestService } from '../helpers/service';

/** Command that runs another one where the package is installed. Empty: on this machine. */
const PREFIX = JSON.parse(process.env['TEST_PACKAGE_PREFIX'] ?? '[]') as string[];
const KEPT =
  /^(PATH|HOME|LANG|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_SESSION_TYPE|XDG_CURRENT_DESKTOP|DBUS_SESSION_BUS_ADDRESS|ELECTRON_OZONE_PLATFORM_HINT)$/;

/** Runs a command next to the package, with these variables. */
export function runThere(
  command: string[],
  options: { cwd: string; env?: Record<string, string> },
): ChildProcess {
  const git = Object.entries(process.env).filter(([name]) => name.startsWith('GIT_CONFIG_'));
  const variables = { ...Object.fromEntries(git), ...options.env } as Record<string, string>;
  const [program = '', ...rest] = PREFIX;
  if (program === '') {
    const kept = Object.entries(process.env).filter(([name]) => KEPT.test(name));
    const [file = '', ...args] = command;
    const env = { ...Object.fromEntries(kept), ...variables };
    return spawn(file, args, { cwd: options.cwd, env });
  }
  const env = Object.entries(variables).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
  const container = rest.pop() ?? '';
  return spawn(program, [...rest, ...env, '--workdir', options.cwd, container, ...command]);
}

export async function outputOf(
  child: ChildProcess,
): Promise<{ code: number | null; text: string }> {
  let text = '';
  for (const stream of [child.stdout, child.stderr])
    stream?.setEncoding('utf8').on('data', (chunk: string) => {
      text += chunk;
    });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  return { code, text };
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });

/** The folders of the user, made of those the service of the tests has filled. */
export async function userFolders(test: TestService): Promise<Record<string, string>> {
  const { directory, context } = test.folder;
  const [data, config] = [path.join(directory, 'xdg-data'), path.join(directory, 'xdg-config')];
  await mkdir(data);
  await mkdir(config);
  await symlink(context.dataDirectory, path.join(data, 'doublepush'));
  await symlink(path.join(directory, 'config'), path.join(config, 'doublepush'));
  return { XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, LANG: 'en_US.UTF-8' };
}

export interface Installed {
  page: Page;
  call: <M extends Method>(method: M, input?: Input<M>) => Promise<Outputs[M]>;
  /** What it wrote on the terminal. */
  log: () => string;
  closed: Promise<unknown>;
  close: () => Promise<void>;
}

/** Starts the application as the user would. Its page is driven from the outside. */
export async function startInstalled(
  program: string,
  env: Record<string, string>,
  cwd: string,
  patience = 30_000,
): Promise<Installed> {
  const port = await freePort();
  const child = runThere([program, `--remote-debugging-port=${port}`], { cwd, env });
  let log = '';
  for (const stream of [child.stdout, child.stderr])
    stream?.setEncoding('utf8').on('data', (text: string) => {
      log += text;
    });
  const closed = new Promise((resolve) => child.on('close', resolve));
  onTestFinished(() => {
    child.kill();
  });
  const deadline = Date.now() + patience;
  for (;;) {
    const isThere = await fetch(`http://127.0.0.1:${port}/json/list`)
      .then((answer) => answer.json() as Promise<{ url: string }[]>)
      .then((pages) =>
        pages.some(({ url }) => url.startsWith('app:') || url.includes('doublepush')),
      )
      .catch(() => false);
    if (isThere) break;
    if (Date.now() > deadline || child.exitCode !== null)
      throw new Error(`The application did not start.\n${log}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = browser.contexts()[0]?.pages()[0];
  if (!page) throw new Error('No page.');
  page.setDefaultTimeout(15_000);
  return {
    page,
    log: () => log,
    closed,
    call: async <M extends Method>(method: M, input?: Input<M>) => {
      const answer = await page.evaluate(
        ([name, value]) =>
          (
            globalThis as unknown as {
              doublepush: { call: (name: string, value: unknown) => Promise<unknown> };
            }
          ).doublepush.call(name, value),
        [method, input] as const,
      );
      if (typeof answer !== 'object' || answer === null || !('ok' in answer))
        throw new Error(`${method}: ${JSON.stringify(answer)}`);
      return answer.ok as Outputs[M];
    },
    close: async () => {
      await page.close();
      await closed;
    },
  };
}

/** The process that draws the page of this user folder, as the system sees it. */
export async function rendererOf(dataHome: string): Promise<{ command: string; status: string }> {
  for (const id of await readdir('/proc')) {
    if (!/^\d+$/.test(id)) continue;
    const command = await readFile(`/proc/${id}/cmdline`, 'utf8').catch(() => '');
    if (!command.includes('--type=renderer') || !command.includes(dataHome)) continue;
    return { command, status: await readFile(`/proc/${id}/status`, 'utf8') };
  }
  throw new Error('No renderer was found.');
}
