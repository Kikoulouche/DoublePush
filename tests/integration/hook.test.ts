import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ensureHook } from '../../src/core/security/protect';
import {
  allObjects,
  createSandbox,
  filesOf,
  hookRunner,
  okGit,
  rawGit,
  type Sandbox,
} from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

const hookFile = (sandbox: Sandbox): string => path.join(sandbox.project, '.git/hooks/pre-push');

async function commitByHand(sandbox: Sandbox, file: string, content: string): Promise<void> {
  await sandbox.write(file, content);
  await okGit(sandbox.project, 'add', '-f', file);
  await okGit(sandbox.project, 'commit', '-q', '-m', 'By hand');
}

const writeScript = async (file: string, body: string): Promise<void> => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
};

describe('a push typed by hand', () => {
  it('goes through when it is clean', async () => {
    const sandbox = await createSandbox();
    await commitByHand(sandbox, 'README.md', 'Hello\n');
    const result = await rawGit(sandbox.project, 'push', 'origin', 'main');
    expect(result.stderr).not.toContain('DoublePush');
    expect(result.code).toBe(0);
    expect(await filesOf(sandbox.publicServer)).toEqual(['README.md']);
  });

  it.each([
    ['a .env', '.env', `API_SECRET=${FAKE.envValue}`, 'file forbidden'],
    ['a token', 'src/a.js', FAKE.github, 'GitHub token'],
    ['a value of the .env', 'src/a.js', `x = '${FAKE.envValue}'`, 'API_SECRET (.env)'],
  ])('is blocked by %s', async (_, file, content, reason) => {
    const sandbox = await createSandbox();
    await commitByHand(sandbox, file, content);
    const result = await rawGit(sandbox.project, 'push', 'origin', 'main');
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(reason);
    expect(result.stderr).not.toContain(FAKE.envValue);
    expect(result.stderr).not.toContain(FAKE.github);
    expect((await allObjects(sandbox.publicServer)).length).toBe(0);
  });

  it('is blocked by a secret in a tag or a branch name, but may delete a branch', async () => {
    const sandbox = await createSandbox();
    await commitByHand(sandbox, 'README.md', 'Hello\n');
    await okGit(sandbox.project, 'push', '-q', 'origin', 'main', 'main:old');
    await okGit(sandbox.project, 'tag', '-a', 'v1', '-m', `Key ${FAKE.envValue}`);
    expect((await rawGit(sandbox.project, 'push', 'origin', 'v1')).code).not.toBe(0);
    const named = `main:refs/heads/${FAKE.envValue}`;
    expect((await rawGit(sandbox.project, 'push', 'origin', named)).code).not.toBe(0);
    await okGit(sandbox.project, 'tag', '-a', 'v2', '-m', 'Clean');
    expect((await rawGit(sandbox.project, 'push', 'origin', 'v2')).code).toBe(0);
    expect((await rawGit(sandbox.project, 'push', 'origin', ':old')).code).toBe(0);
  });

  it('goes through when it is clean, to an address typed by hand', async () => {
    const sandbox = await createSandbox();
    await commitByHand(sandbox, 'README.md', 'Hello\n');
    const address = pathToFileURL(sandbox.publicServer).href;
    expect(await rawGit(sandbox.project, 'push', address, 'main')).toMatchObject({ code: 0 });
    await commitByHand(sandbox, '.env', `API_SECRET=${FAKE.envValue}`);
    const blocked = await rawGit(sandbox.project, 'push', address, 'main');
    expect(blocked.stderr).toContain('file forbidden');
  });

  it('is blocked when what Git says is lost on the way', async () => {
    const sandbox = await createSandbox();
    await commitByHand(sandbox, 'README.md', 'Hello\n');
    const hook = await readFile(hookFile(sandbox), 'utf8');
    const deaf = hook.replace("feed; } | '", "feed; } | : | '");
    expect(deaf).not.toBe(hook);
    await writeFile(hookFile(sandbox), deaf);
    const result = await rawGit(sandbox.project, 'push', 'origin', 'main');
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('did not receive');
    expect((await allObjects(sandbox.publicServer)).length).toBe(0);
    // Without anything to send, there is nothing to block.
    await writeFile(hookFile(sandbox), hook);
    expect((await rawGit(sandbox.project, 'push', 'origin', 'main')).code).toBe(0);
    expect((await rawGit(sandbox.project, 'push', 'origin', 'main')).code).toBe(0);
  });

  it('goes through when the program writes an empty line first, as Electron does', async () => {
    const sandbox = await createSandbox();
    const program = path.join(sandbox.directory, 'electron');
    await writeScript(program, `printf '\\r\\n'\nexec '${hookRunner.command}' "$@"`);
    const runner = { command: program, args: hookRunner.args };
    await ensureHook(sandbox.repo, runner, sandbox.store.hookContext);
    await commitByHand(sandbox, '.env', `API_SECRET=${FAKE.envValue}`);
    const blocked = await rawGit(sandbox.project, 'push', 'origin', 'main');
    expect(blocked.stderr).toContain('file forbidden');
    await okGit(sandbox.project, 'rm', '-q', '--cached', '.env');
    await okGit(sandbox.project, 'commit', '-q', '--amend', '--allow-empty', '-m', 'Clean');
    expect((await rawGit(sandbox.project, 'push', 'origin', 'main')).code).toBe(0);
  });

  it('is blocked when the check cannot run', async () => {
    const sandbox = await createSandbox();
    await commitByHand(sandbox, 'README.md', 'Hello\n');
    const push = async (): Promise<number> =>
      (await rawGit(sandbox.project, 'push', 'origin', 'main')).code;

    // The application is gone, or answers success without having checked anything.
    for (const runner of [
      { command: path.join(sandbox.directory, 'missing'), args: [] },
      { command: process.execPath, args: ['-e', '0'] },
    ]) {
      await ensureHook(sandbox.repo, runner, sandbox.store.hookContext);
      expect(await push()).not.toBe(0);
    }
    // Its settings are gone, or damaged.
    await sandbox.protect();
    await rename(sandbox.store.hookContext, `${sandbox.store.hookContext}.bak`);
    expect(await push()).not.toBe(0);
    await writeFile(sandbox.store.hookContext, '{"version":1}');
    expect(await push()).not.toBe(0);

    await sandbox.protect();
    expect(await push()).toBe(0);
  });

  it('cannot send the public repository to the private server', async () => {
    const sandbox = await createSandbox();
    await commitByHand(sandbox, 'README.md', 'Hello\n');
    const result = await rawGit(sandbox.project, 'push', sandbox.privateServer, 'main');
    expect(result.code).not.toBe(0);
    expect((await allObjects(sandbox.privateServer)).length).toBe(0);
  });
});

describe('hooks that were already there', () => {
  it('still run, after the check, with the same input', async () => {
    const sandbox = await createSandbox();
    const trace = path.join(sandbox.directory, 'trace.txt').replaceAll('\\', '/');
    await writeScript(hookFile(sandbox), `cat > '${trace}'; echo "$1" >> '${trace}'`);
    expect((await sandbox.protect()).hookRepaired).toBe(true);
    expect((await sandbox.protect()).hookRepaired).toBe(false);

    await commitByHand(sandbox, 'README.md', 'Hello\n');
    expect((await rawGit(sandbox.project, 'push', 'origin', 'main')).code).toBe(0);
    expect(await readFile(trace, 'utf8')).toMatch(/^refs\/heads\/main .*\norigin\n$/);

    // Its refusal counts too.
    await writeScript(`${hookFile(sandbox)}.before-doublepush`, 'exit 3');
    await commitByHand(sandbox, 'README.md', 'Again\n');
    expect((await rawGit(sandbox.project, 'push', 'origin', 'main')).code).not.toBe(0);
  });

  it('are relayed when core.hooksPath is in use, without touching that folder', async () => {
    const sandbox = await createSandbox();
    const trace = path.join(sandbox.directory, 'trace.txt').replaceAll('\\', '/');
    await writeScript(path.join(sandbox.project, '.husky/_/pre-commit'), `echo c >> '${trace}'`);
    await writeScript(path.join(sandbox.project, '.husky/_/pre-push'), `echo p >> '${trace}'`);
    await okGit(sandbox.project, 'config', 'core.hooksPath', '.husky/_');
    expect((await sandbox.protect()).hookRepaired).toBe(true);
    expect((await sandbox.protect()).hookRepaired).toBe(false);

    await commitByHand(sandbox, 'README.md', 'Hello\n');
    expect((await rawGit(sandbox.project, 'push', 'origin', 'main')).code).toBe(0);
    expect(await readFile(trace, 'utf8')).toBe('c\np\n');
    await commitByHand(sandbox, 'src/a.js', FAKE.github);
    expect((await rawGit(sandbox.project, 'push', 'origin', 'main')).code).not.toBe(0);

    // "npm install" puts Husky back: the next verification repairs that.
    await okGit(sandbox.project, 'config', 'core.hooksPath', '.husky/_');
    expect((await sandbox.protect()).hookRepaired).toBe(true);
    expect((await rawGit(sandbox.project, 'push', 'origin', 'main')).code).not.toBe(0);
  });

  it('is put back when it was deleted or replaced', async () => {
    const sandbox = await createSandbox();
    await rm(hookFile(sandbox));
    expect((await sandbox.protect()).hookRepaired).toBe(true);
    await writeScript(hookFile(sandbox), 'exit 0');
    expect((await sandbox.protect()).hookRepaired).toBe(true);
    await commitByHand(sandbox, 'src/a.js', FAKE.github);
    expect((await rawGit(sandbox.project, 'push', 'origin', 'main')).code).not.toBe(0);
  });
});

describe('.git/info/exclude', () => {
  it('keeps the lines of the user', async () => {
    const sandbox = await createSandbox();
    const file = path.join(sandbox.project, '.git/info/exclude');
    await writeFile(file, 'mine.txt');
    await sandbox.protect();
    await sandbox.protect();
    const text = await readFile(file, 'utf8');
    expect(text.startsWith('mine.txt\n')).toBe(true);
    expect(text.match(/>>> DoublePush/g)).toHaveLength(1);
  });
});
