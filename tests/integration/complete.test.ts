import {
  appendFile,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  utimes,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertNotLinked } from '../../src/core/security/destination';
import { pushComplete } from '../../src/core/sync/push';
import { writeAtomic } from '../../src/core/storage/files';
import { withLock } from '../../src/core/storage/lock';
import { createSandbox, filesOf, okGit, rawGit, read } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

describe('the complete repository', () => {
  it('holds everything but the exclusions, and names the public commit', async () => {
    const sandbox = await createSandbox({ gitignore: '.env\nnode_modules/\ndist/\n' });
    await sandbox.write('node_modules/lib/index.js', 'x');
    await sandbox.write('apps/web/dist/bundle.js', 'x');
    await sandbox.write('.doublepush.json', '{}');
    const { commit } = await sandbox.commitPublic('First');
    await sandbox.commitComplete('First\n\nCo-Authored-By: A <a@example.invalid>');

    expect((await filesOf(sandbox.store.completeGitDir)).sort()).toEqual([
      '.doublepush.json',
      '.env',
      '.gitignore',
      'src/app.js',
    ]);
    expect(await filesOf(sandbox.project)).toEqual(['.gitignore', 'src/app.js']);
    const message = await sandbox.completeGit('log', '-1', '--format=%B');
    expect(message.split('\n').at(-1)).toBe(`Commit-Public: ${commit ?? ''}`);
  });

  it('keeps an excluded file that the public side has', async () => {
    const sandbox = await createSandbox();
    await sandbox.write('dist/app.js', 'x');
    await sandbox.commitPublic();
    await sandbox.commitComplete();
    expect(await filesOf(sandbox.store.completeGitDir)).toContain('dist/app.js');
  });

  it('stops following a file once it is excluded, and leaves it on disk', async () => {
    const sandbox = await createSandbox({ gitignore: '.env\ncache/\n' });
    await sandbox.write('cache/a.bin', 'x');
    await sandbox.commitComplete('One', []);
    const record = await sandbox.commitComplete('Two', ['cache/']);
    expect(record.excluded).toEqual(['cache/a.bin']);
    expect(await filesOf(sandbox.store.completeGitDir)).not.toContain('cache/a.bin');
    expect((await read(sandbox, 'cache/a.bin')).toString()).toBe('x');
  });

  it('accepts unusual names, public or private', async () => {
    const names = [
      'src/[id]/page name.tsx',
      'src/[...slug]/é à ü.ts',
      '#hash.txt',
      '!bang.txt',
      '-dash.txt',
      `${'long folder name/'.repeat(12)}file.txt`,
      ...(process.platform === 'win32'
        ? []
        : ['star*.txt', 'quote".txt', 'back\\slash.txt', 'new\nline.txt', ':(top)magic']),
    ];
    const sandbox = await createSandbox({ gitignore: '/private/\n' });
    if (process.platform === 'win32')
      await okGit(sandbox.project, 'config', 'core.longpaths', 'true');
    for (const name of names) {
      await sandbox.write(name, name);
      await sandbox.write(`private/${name}`, `${name}\r\n`);
    }
    expect((await sandbox.commitPublic()).status).toBe('committed');
    expect((await sandbox.commitComplete()).skipped).toEqual([]);
    const publicFiles = await filesOf(sandbox.project);
    const files = await filesOf(sandbox.store.completeGitDir);
    for (const name of names) {
      expect(publicFiles).toContain(name);
      expect(files).toContain(name);
      expect(files).toContain(`private/${name}`);
    }
    expect(publicFiles.some((name) => name.startsWith('private/'))).toBe(false);
  });

  it('follows deletions and renames of private files', async () => {
    const sandbox = await createSandbox();
    await sandbox.write('conf/.env.local', 'A=1\n');
    await sandbox.commitComplete('One');
    await sandbox.remove('.env');
    await rename(
      path.join(sandbox.project, 'conf/.env.local'),
      path.join(sandbox.project, 'conf/.env.other'),
    );
    await sandbox.commitComplete('Two');
    const files = await filesOf(sandbox.store.completeGitDir);
    expect(files).toContain('conf/.env.other');
    expect(files).not.toContain('conf/.env.local');
    expect(files).not.toContain('.env');
  });

  it('makes no empty commit, on either side', async () => {
    const sandbox = await createSandbox();
    await sandbox.commitPublic();
    await sandbox.commitComplete();
    expect((await sandbox.commitPublic()).status).toBe('nothing-new');
    expect((await sandbox.commitComplete()).status).toBe('nothing-new');

    // A change to a private file concerns one side only.
    await sandbox.write('.env', 'OTHER=1\n');
    expect((await sandbox.commitPublic()).status).toBe('nothing-new');
    expect((await sandbox.commitComplete()).status).toBe('committed');
  });

  it('warns that a nested repository is not saved', async () => {
    const sandbox = await createSandbox({ gitignore: '.env\nvendor/\n' });
    await sandbox.write('vendor/lib/a.txt', 'x');
    await okGit(path.join(sandbox.project, 'vendor/lib'), 'init', '-q');
    const record = await sandbox.commitComplete();
    expect(record.skipped).toEqual([{ path: 'vendor/lib/', reason: 'nested-repository' }]);
  });

  it('keeps private files byte for byte, whatever the line endings', async () => {
    const env = `A=1\r\nAPI_SECRET=${FAKE.envValue}\r\n`;
    const sandbox = await createSandbox({ env, autocrlf: true, gitignore: '.env\r\n' });
    await sandbox.write('.gitattributes', '* text=auto\r\n');
    await sandbox.write('src/app.js', 'line\r\n');
    await sandbox.commitPublic();
    await sandbox.commitComplete();
    const blob = async (file: string): Promise<string> =>
      (
        await rawGit(sandbox.store.completeGitDir, 'cat-file', 'blob', `main:${file}`)
      ).stdout.toString();
    expect(await blob('.env')).toBe(env);
    // A public file is stored as on the public side.
    expect(await blob('src/app.js')).toBe('line\n');
    expect(await sandbox.completeGit('status', '--porcelain', '-uno')).toBe('');
    expect(await okGit(sandbox.project, 'status', '--porcelain')).toBe('');
    expect((await sandbox.commitComplete()).status).toBe('nothing-new');
  });

  it('stores the content of Git LFS files, not a pointer', async () => {
    const sandbox = await createSandbox();
    await okGit(sandbox.project, 'config', '--global', 'filter.fake.clean', 'echo pointer');
    try {
      await sandbox.write('.gitattributes', '*.bin filter=fake\n');
      await sandbox.write('big.bin', 'real content\n');
      await sandbox.commitComplete();
      expect(await okGit(sandbox.store.completeGitDir, 'cat-file', 'blob', 'main:big.bin')).toBe(
        'real content',
      );
    } finally {
      await okGit(sandbox.project, 'config', '--global', '--unset', 'filter.fake.clean');
    }
  });
});

describe('destinations', () => {
  it('refuses any other address for the complete repository', async () => {
    const sandbox = await createSandbox();
    await sandbox.commitComplete();
    const refused = { code: 'wrong-destination' };

    // By hand, with an address typed directly.
    const args = [
      `--git-dir=${sandbox.store.completeGitDir}`,
      'push',
      sandbox.publicServer,
      'main',
    ];
    expect((await rawGit(sandbox.project, ...args)).code).not.toBe(0);

    await sandbox.completeGit('remote', 'set-url', '--push', 'private', sandbox.publicServer);
    await expect(sandbox.sendComplete()).rejects.toMatchObject(refused);
    await sandbox.completeGit('config', '--unset', 'remote.private.pushurl');

    await sandbox.completeGit('remote', 'add', 'other', sandbox.publicServer);
    await expect(sandbox.sendComplete()).rejects.toMatchObject(refused);
    await sandbox.completeGit('remote', 'remove', 'other');

    // An address rewritten by the settings of Git.
    const rewrite = `url.${sandbox.publicServer}.pushInsteadOf`;
    await sandbox.completeGit('config', rewrite, sandbox.privateServer);
    await expect(sandbox.sendComplete()).rejects.toMatchObject(refused);
    await sandbox.completeGit('config', '--unset', rewrite);

    expect(await okGit(sandbox.publicServer, 'count-objects')).toMatch(/^0 /);
    expect(await sandbox.sendComplete()).toBe('sent');
    expect(await sandbox.sendComplete()).toBe('up-to-date');
  });

  it('refuses to connect .git to the complete repository', async () => {
    const sandbox = await createSandbox();
    const side = { gitDir: sandbox.store.completeGitDir, url: sandbox.privateServer };
    await expect(assertNotLinked(sandbox.repo, side)).resolves.toBeUndefined();
    const refused = { code: 'repositories-linked' };

    for (const url of [side.gitDir, side.url]) {
      await okGit(sandbox.project, 'remote', 'add', 'backup', url);
      await expect(assertNotLinked(sandbox.repo, side)).rejects.toMatchObject(refused);
      await okGit(sandbox.project, 'remote', 'remove', 'backup');
    }
    const info = path.join(sandbox.project, '.git/objects/info');
    await mkdir(info, { recursive: true });
    await writeFile(path.join(info, 'alternates'), path.join(side.gitDir, 'objects') + '\n');
    await expect(assertNotLinked(sandbox.repo, side)).rejects.toMatchObject(refused);
  });

  it.each(['public', 'unknown'] as const)('sends nothing when the server is %s', async (state) => {
    const sandbox = await createSandbox();
    await sandbox.commitComplete();
    await expect(sandbox.sendComplete(state)).rejects.toMatchObject({ code: 'not-private' });
    expect(await okGit(sandbox.privateServer, 'count-objects')).toMatch(/^0 /);
  });

  it('never overwrites newer commits on the server', async () => {
    const sandbox = await createSandbox();
    await sandbox.commitPublic();
    await sandbox.sendPublic();
    const other = path.join(sandbox.directory, 'other');
    await okGit(sandbox.directory, 'clone', '-q', '-b', 'main', sandbox.publicServer, other);
    await okGit(other, 'commit', '-q', '--allow-empty', '-m', 'Elsewhere');
    await okGit(other, 'push', '-q', 'origin', 'main');
    await sandbox.write('src/app.js', 'changed');
    await sandbox.commitPublic();
    await expect(sandbox.sendPublic()).rejects.toMatchObject({ code: 'not-fast-forward' });
    expect(await okGit(sandbox.publicServer, 'log', '-1', '--format=%s', 'main')).toBe('Elsewhere');
  });
});

describe('the state of the project', () => {
  it('can cancel an operation without damage', async () => {
    const sandbox = await createSandbox();
    await sandbox.commitComplete();
    const controller = new AbortController();
    controller.abort();
    await expect(
      pushComplete({
        complete: sandbox.complete,
        visibility: () => Promise.resolve('private'),
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'aborted' });
    await sandbox.completeGit('fsck', '--strict');
    expect(await sandbox.sendComplete()).toBe('sent');
  });

  it('refuses to commit during a merge or outside of a branch', async () => {
    const sandbox = await createSandbox();
    await sandbox.commitPublic();
    await okGit(sandbox.project, 'checkout', '-q', '--detach');
    await sandbox.write('src/app.js', 'x');
    await expect(sandbox.commitPublic()).rejects.toMatchObject({ code: 'detached-head' });
    await okGit(sandbox.project, 'checkout', '-q', 'main');
    await writeFile(path.join(sandbox.project, '.git/MERGE_HEAD'), '');
    await expect(sandbox.commitPublic()).rejects.toMatchObject({ code: 'operation-in-progress' });
  });

  it('runs one operation at a time, and recovers from a crash', async () => {
    const { store } = await createSandbox();
    await withLock(store.lock, async () => {
      await expect(withLock(store.lock, () => Promise.resolve())).rejects.toMatchObject({
        code: 'locked',
      });
    });
    // A process that no longer exists.
    await writeFile(store.lock, JSON.stringify({ pid: 2 ** 30, token: 'x', at: Date.now() }));
    await expect(withLock(store.lock, () => Promise.resolve('done'))).resolves.toBe('done');
    // An unreadable lock may be one that is being written.
    await writeFile(store.lock, '');
    await appendFile(store.lock, '{');
    await expect(withLock(store.lock, () => Promise.resolve())).rejects.toMatchObject({
      code: 'locked',
    });
    // That does not last: this one was cut short by a crash.
    const before = new Date(Date.now() - 120_000);
    await utimes(store.lock, before, before);
    await expect(withLock(store.lock, () => Promise.resolve('done'))).resolves.toBe('done');
  });

  it('replaces a file that another program is reading', async () => {
    const { directory } = await createSandbox();
    const file = path.join(directory, 'settings.json');
    await writeAtomic(file, 'old');
    const reader = await open(file, 'r');
    const free = setTimeout(() => void reader.close(), 400);
    try {
      await writeAtomic(file, 'new');
    } finally {
      clearTimeout(free);
      await reader.close().catch(() => undefined);
    }
    expect(await readFile(file, 'utf8')).toBe('new');
    expect((await readdir(directory)).filter((name) => name.includes('settings'))).toHaveLength(1);
  });

  it.runIf(process.platform === 'win32')('is not fooled by a number used again', async () => {
    const { store } = await createSandbox();
    const pipe = '\\\\.\\pipe\\doublepush-lock-gone';
    const lock = { pid: process.pid, token: 'x', at: Date.now(), pipe };
    await writeFile(store.lock, JSON.stringify(lock));
    await expect(withLock(store.lock, () => Promise.resolve('done'))).resolves.toBe('done');
  });
});
