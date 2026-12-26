import { execFileSync } from 'node:child_process';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exists } from '../../src/core/projects/copy';
import { listProjects, listStores } from '../../src/core/projects/record';
import {
  abandonRecovery,
  downloadProject,
  placeProject,
  resumeRecoveries,
} from '../../src/core/projects/recover';
import { removeProject } from '../../src/core/projects/setup';
import { createMachine, createPair, recoverOn } from '../helpers/machines';
import { okGit, rawGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

/** Adds a commit to a server, as anyone with access to it could. */
function commitOn(server: string, entries: string): void {
  const run = (args: string[], input = ''): string =>
    execFileSync('git', args, { cwd: server, input }).toString('utf8').trim();
  const tree = run(['mktree', '-z', '--missing'], entries);
  const who = ['-c', 'user.name=x', '-c', 'user.email=x@example.invalid'];
  const parent = run(['rev-parse', 'main']);
  const commit = run([...who, 'commit-tree', tree, '-p', parent], 'Crafted');
  run(['update-ref', 'refs/heads/main', commit]);
}

const blobOn = (server: string, content: string): string =>
  execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: server, input: content })
    .toString('utf8')
    .trim();

describe('recovering a project', () => {
  it('brings back every file, a clean .git and the protections', async () => {
    const { folder, first } = await createMachine();
    await first.write('deep/er/.env.local', 'A=1\r\nB=2\r\n');
    await first.send();
    const { machine, recovery } = await recoverOn(folder, 'other');
    expect(recovery).toMatchObject({ branch: 'main', invalidProjectFile: false, impossible: [] });
    // The address of the test server is a folder: useless to other machines, so not shared.
    expect(recovery.suggested).toMatchObject({ name: 'Shop', publicUrl: null });
    expect(await machine.read('deep/er/.env.local')).toBe('A=1\r\nB=2\r\n');
    expect(await machine.status()).toEqual(['', '']);
    expect(await machine.git('remote', 'get-url', 'origin')).toBe(folder.publicServer);
    expect(await machine.git('log', '--format=%s')).toBe(await first.git('log', '--format=%s'));

    // Protected at once, against any program.
    await okGit(machine.root, 'add', '-f', '.env');
    await okGit(machine.root, 'commit', '-q', '-m', 'Mistake');
    expect((await rawGit(machine.root, 'push', 'origin', 'HEAD')).code).not.toBe(0);
    expect(await readdir(path.join(folder.directory, 'other'))).toEqual(['shop']);
  });

  it('can do without the public side, and be removed without losing a file', async () => {
    const { folder, first } = await createMachine();
    await first.send();
    const { machine } = await recoverOn(folder, 'other', { choices: { publicUrl: null } });
    expect(machine.project.record.publicRemote).toBeNull();
    expect((await machine.send()).private.status).toBe('up-to-date');
    const { dataDirectory } = machine.context;
    await removeProject(dataDirectory, machine.project.record.id, { restoreGit: false });
    expect(await machine.read('.env')).toContain(FAKE.envValue);
    expect(await machine.read('.doublepush.json')).toContain('Shop');
  });

  it('starts from the public commit of the files, not from a later one', async () => {
    const { folder, second } = await createPair();
    // A later public commit, that the private side does not know.
    const other = path.join(folder.directory, 'site');
    await okGit(folder.directory, 'clone', '-q', folder.publicServer, other);
    await writeFile(path.join(other, 'README.md'), 'From the site\n');
    await okGit(other, 'add', '.');
    await okGit(other, 'commit', '-q', '-m', 'README');
    await okGit(other, 'push', '-q', 'origin', 'HEAD');
    const { machine } = await recoverOn(folder, 'third');
    expect(await machine.git('rev-parse', 'HEAD')).toBe(await second.git('rev-parse', 'HEAD'));
    expect(await machine.status()).toEqual(['', '']);
    expect((await machine.send()).public.status).toBe('behind');
    await machine.receive();
    expect(await machine.read('README.md')).toBe('From the site\n');
  });

  it('refuses a folder that holds something, and an empty repository', async () => {
    const { folder, first } = await createMachine();
    await expect(recoverOn(folder, 'other')).rejects.toMatchObject({ code: 'nothing-to-recover' });
    await first.send();
    await mkdir(path.join(folder.directory, 'other', 'shop'), { recursive: true });
    await writeFile(path.join(folder.directory, 'other', 'shop', 'mine.txt'), 'mine');
    await expect(recoverOn(folder, 'other')).rejects.toMatchObject({ code: 'folder-not-empty' });
    expect(await readdir(path.join(folder.directory, 'other', 'shop'))).toEqual(['mine.txt']);
    for (const name of ['../out', '.git', 'a/b', '..'])
      await expect(recoverOn(folder, 'other', { choices: { folder: name } })).rejects.toMatchObject(
        { code: 'invalid-input' },
      );
  });

  it('asks when the public repository has nothing to do with the files', async () => {
    const { folder, first } = await createMachine();
    await first.send();
    const stranger = path.join(folder.directory, 'stranger.git');
    await okGit(folder.directory, 'init', '-q', '--bare', '-b', 'main', stranger);
    const blob = blobOn(stranger, 'x');
    const tree = path.join(folder.directory, 'work');
    await okGit(folder.directory, 'clone', '-q', stranger, tree);
    await writeFile(path.join(tree, 'x'), blob);
    await okGit(tree, 'add', '.');
    await okGit(tree, 'commit', '-q', '-m', 'Unrelated');
    await okGit(tree, 'push', '-q', 'origin', 'HEAD:main');
    await expect(
      recoverOn(folder, 'other', { choices: { publicUrl: stranger } }),
    ).rejects.toMatchObject({ code: 'public-diverged' });
    expect(await readdir(path.join(folder.directory, 'other'))).toEqual([]);
  });

  it('can be given up, and leaves nothing after a crash', async () => {
    const { folder, first } = await createMachine();
    await first.send();
    const context = { ...folder.context, dataDirectory: path.join(folder.directory, 'fresh') };
    const options = { privateUrl: folder.privateServer, allowInsecure: true };
    const { id } = await downloadProject(options, context);
    await abandonRecovery(context.dataDirectory, id);
    expect(await listStores(context.dataDirectory)).toEqual([]);
    await downloadProject(options, context);
    await resumeRecoveries(context);
    expect(await listStores(context.dataDirectory)).toEqual([]);
    expect(await readdir(path.join(context.dataDirectory, 'depots'))).toEqual([]);
    expect(await listProjects(context.dataDirectory)).toEqual([]);
  });
});

describe('a repository that means harm', () => {
  it('refuses names that would be read as .git', async () => {
    const { folder, first } = await createMachine();
    await first.send();
    for (const name of ['.GIT', 'git~1', '.git.', '.g\u200Cit']) {
      const config = blobOn(folder.privateServer, '[core]\n\tfsmonitor = touch pwned\n');
      commitOn(folder.privateServer, `100644 blob ${config}\t${name}\0`);
      await expect(recoverOn(folder, 'other'), name).rejects.toMatchObject({
        code: 'unsafe-content',
      });
      await expect(first.receive(), name).rejects.toMatchObject({ code: 'unsafe-content' });
      await okGit(folder.privateServer, 'update-ref', 'refs/heads/main', 'main~1');
    }
  });

  it('runs nothing, and takes no protection away', async () => {
    const { folder, first } = await createMachine();
    await first.send();
    const proof = path.join(folder.directory, 'pwned');
    // Settings, hooks and filters: only files, like any other.
    await first.write('hooks/post-checkout', `#!/bin/sh\ntouch '${proof}'\n`);
    await first.write('.gitattributes', '* filter=evil diff=evil merge=evil\n');
    await first.write(
      '.doublepush.json',
      JSON.stringify({
        version: 1,
        name: 'Shop',
        publicUrl: null,
        branch: 'main',
        exclusions: [],
        protections: false,
        onReceive: `touch '${proof}'`,
      }),
    );
    await first.send();
    const { machine, recovery } = await recoverOn(folder, 'other');
    expect(recovery).toMatchObject({ suggested: undefined, invalidProjectFile: true });
    expect(machine.project.record.exclusions).toContain('node_modules/');
    expect(await exists(proof)).toBe(false);
    const { status } = (await machine.receive()).result;
    expect(status).toBe('done');
    expect(await exists(proof)).toBe(false);
    if (process.platform !== 'win32')
      expect((await stat(machine.project.store.directory)).mode & 0o077).toBe(0);
  });

  it('ignores a public address chosen by someone else', async () => {
    const { folder, first, second } = await createPair();
    const url = 'https://example.invalid/evil/shop.git';
    const file = JSON.parse(await second.read('.doublepush.json')) as object;
    await second.write('.doublepush.json', JSON.stringify({ ...file, publicUrl: url }));
    await second.send();
    await first.receive();
    expect(await first.git('remote', 'get-url', 'origin')).toBe(folder.publicServer);
    expect(first.project.record.publicRemote).toBe('origin');
  });

  it('does not place a project in the data folder', async () => {
    const { folder, first } = await createMachine();
    await first.send();
    const context = { ...folder.context, dataDirectory: path.join(folder.directory, 'fresh') };
    const options = { privateUrl: folder.privateServer, allowInsecure: true };
    const { id } = await downloadProject(options, context);
    const choices = {
      name: 'Shop',
      parent: context.dataDirectory,
      folder: 'shop',
      publicUrl: null,
      language: 'en',
    } as const;
    await expect(placeProject(id, choices, context)).rejects.toMatchObject({
      code: 'unsupported-project',
    });
  });
});
