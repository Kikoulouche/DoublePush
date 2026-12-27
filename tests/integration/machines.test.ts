import { chmod, mkdir, readdir, rename, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exists } from '../../src/core/projects/copy';
import { createPair } from '../helpers/machines';
import { allObjects, filesOf, okGit, rawGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

const done = { status: 'done' } as const;

describe('receiving the news', () => {
  it('goes back and forth between two machines, without a false change', async () => {
    const { folder, first, second } = await createPair();
    expect(await second.read('.env')).toBe(`API_SECRET=${FAKE.envValue}\n`);
    expect(await second.status()).toEqual(['', '']);
    expect((await second.send()).private.status).toBe('up-to-date');

    await second.write('src/new.js', 'export default 1;\n');
    await second.write('.env', `API_SECRET=${FAKE.envValue}\nADDED=1\n`);
    await second.remove('src/app.js');
    expect(await second.send('Second')).toMatchObject({
      private: { status: 'sent' },
      public: { status: 'sent' },
    });

    const { result } = await first.receive();
    expect(result).toMatchObject({
      ...done,
      changed: 3,
      private: { status: 'received' },
      public: { status: 'received' },
      notices: [],
      aside: [],
      exposed: [],
    });
    expect(await first.read('.env')).toContain('ADDED=1');
    expect(await first.read('src/new.js')).toBe('export default 1;\n');
    expect(await exists(path.join(first.root, 'src/app.js'))).toBe(false);
    expect(await first.status()).toEqual(['', '']);
    // Same commits everywhere: nothing had to be made here.
    expect(await first.git('rev-parse', 'HEAD')).toBe(await second.git('rev-parse', 'HEAD'));
    expect(await first.project.complete.head()).toBe(await second.project.complete.head());
    expect(await first.send()).toMatchObject({
      private: { status: 'up-to-date' },
      public: { status: 'up-to-date' },
    });
    expect((await allObjects(folder.publicServer)).includes(FAKE.envValue)).toBe(false);
    expect((await allObjects(first.root)).includes(FAKE.envValue)).toBe(false);
    expect((await allObjects(second.root)).includes(FAKE.envValue)).toBe(false);

    // Nothing left to receive.
    expect((await first.receive()).result).toMatchObject({
      ...done,
      changed: 0,
      private: { status: 'nothing-new' },
    });
  });

  it('joins the work of both machines, and saves the local one first', async () => {
    const { folder, first, second } = await createPair();
    await second.write('src/second.js', '2\n');
    await second.write('.env.local', 'SECOND=1\n');
    await second.send('Second');
    await first.write('src/first.js', '1\n');
    await first.write('notes.private.txt', 'mine\n');
    // Refused by both servers: the other machine is ahead.
    expect(await first.send('Too early')).toMatchObject({
      private: { status: 'behind' },
      public: { status: 'behind' },
    });

    const { result } = await first.receive();
    expect(result).toMatchObject({ ...done, notices: [], aside: [] });
    expect(await first.read('src/second.js')).toBe('2\n');
    expect(await first.read('src/first.js')).toBe('1\n');
    expect(await first.read('.env.local')).toBe('SECOND=1\n');
    // The local work is still to be published, and only that.
    expect((await first.status())[0].split('\n')).toEqual([
      '?? notes.private.txt',
      '?? src/first.js',
    ]);
    expect(await first.send('Together')).toMatchObject({
      private: { status: 'sent' },
      public: { status: 'sent' },
    });
    await second.receive();
    expect(await second.read('src/first.js')).toBe('1\n');
    expect(await second.status()).toEqual(['', '']);
    expect(await filesOf(folder.publicServer)).not.toContain('.env.local');
    await okGit(folder.publicServer, 'fsck', '--strict');
    await okGit(folder.privateServer, 'fsck', '--strict');
  });

  it('receives a commit made on the site of the public service', async () => {
    const { folder, first, second } = await createPair();
    // As the site would: a commit on the server that no machine made.
    const other = path.join(folder.directory, 'site');
    await okGit(folder.directory, 'clone', '-q', folder.publicServer, other);
    const site = (...args: string[]): Promise<string> => okGit(other, ...args);
    await site('config', 'core.hooksPath', '/dev/null');
    await site('mv', 'src/app.js', 'src/main.js');
    await site('commit', '-q', '-m', 'Rename on the site');
    await site('push', '-q', 'origin', 'HEAD');

    await first.write('.env', 'API_SECRET=changed-here\n');
    const { result } = await first.receive();
    expect(result).toMatchObject({
      ...done,
      private: { status: 'nothing-new' },
      public: { status: 'received' },
    });
    expect(await first.read('src/main.js')).toContain('hello');
    expect(await exists(path.join(first.root, 'src/app.js'))).toBe(false);
    expect(await first.read('.env')).toBe('API_SECRET=changed-here\n');
    expect(await first.status()).toEqual(['', '']);
    expect(await first.git('rev-parse', 'HEAD')).toBe(await site('rev-parse', 'HEAD'));

    // The next send does not undo it, and the other machine gets everything.
    expect(await first.send()).toMatchObject({ public: { status: 'up-to-date' } });
    await second.receive();
    expect(await second.read('src/main.js')).toContain('hello');
    expect(await second.read('.env')).toBe('API_SECRET=changed-here\n');
    expect(await second.status()).toEqual(['', '']);
  });

  it('keeps public commits that were not sent', async () => {
    const { folder, first, second } = await createPair();
    await second.write('src/second.js', '2\n');
    await second.send('Second');
    await first.write('src/first.js', '1\n');
    await first.git('add', 'src/first.js');
    await first.git('commit', '-q', '-m', 'By hand');
    const mine = await first.git('rev-parse', 'HEAD');

    expect((await first.receive()).result).toMatchObject(done);
    await first.git('merge-base', '--is-ancestor', mine, 'HEAD');
    expect(await first.status()).toEqual(['', '']);
    expect(await first.send('Both')).toMatchObject({
      private: { status: 'sent' },
      public: { status: 'sent' },
    });
    expect(await okGit(folder.publicServer, 'log', '--format=%s', 'main')).toContain('By hand');
  });

  it('never overwrites a file that no commit holds', async () => {
    const { first, second } = await createPair();
    await second.write('build/report.txt', 'excluded here, forced there\n');
    await second.git('add', '-f', 'build/report.txt');
    await second.git('commit', '-q', '-m', 'Forced');
    await second.send();
    // An exclusion covers it on this machine: it is not in the commit that keeps the local work.
    await first.write('build/report.txt', 'only here\n');
    const { result } = await first.receive();
    expect(result).toMatchObject({ ...done, aside: ['build/report.txt'] });
    if (result.status !== 'done' || result.asideFolder === null) throw new Error('not kept');
    expect(await first.read('build/report.txt')).toBe('excluded here, forced there\n');
    const kept = path.join(result.asideFolder, 'build/report.txt');
    expect((await stat(kept)).size).toBe('only here\n'.length);
  });

  it('leaves on the disk a file that another machine excluded', async () => {
    const { first, second } = await createPair();
    await first.write('.gitignore', '.env\ncache/\n');
    await first.write('cache/big.bin', 'local cache\n');
    await first.send();
    await second.receive();
    expect(await second.read('cache/big.bin')).toBe('local cache\n');
    const file = await second.read('.doublepush.json');
    const { exclusions } = JSON.parse(file) as { exclusions: string[] };
    await second.write(
      '.doublepush.json',
      JSON.stringify({ ...(JSON.parse(file) as object), exclusions: [...exclusions, 'cache/'] }),
    );
    second.project.record.exclusions = [...exclusions, 'cache/'];
    await second.send();
    // Changed here in the meantime: still nothing to ask.
    await first.write('cache/big.bin', 'newer local cache\n');
    const { result } = await first.receive();
    expect(result).toMatchObject({ ...done, notices: ['settings-received'] });
    expect(await first.read('cache/big.bin')).toBe('newer local cache\n');
    expect(first.project.record.exclusions).toContain('cache/');
    expect(await first.status()).toEqual(['', '']);
  });

  it('keeps the execution bit, and does not follow a link out of the project', async () => {
    const { folder, first, second } = await createPair();
    await second.write('run.sh', '#!/bin/sh\n');
    await chmod(path.join(second.root, 'run.sh'), 0o755);
    // An exclusion that covers a link as well as a folder.
    await second.write('.directory/logo.txt', 'logo\n');
    await second.git('add', '-f', '.directory/logo.txt');
    await second.git('commit', '-q', '-m', 'Forced');
    await second.send();
    const outside = path.join(folder.directory, 'outside');
    await mkdir(outside);
    // A folder of the project was replaced with a link that leads elsewhere.
    await symlink(outside, path.join(first.root, '.directory'));
    expect((await first.receive()).result).toMatchObject({ ...done, aside: ['.directory'] });
    expect(await readdir(outside)).toEqual([]);
    expect(await first.read('.directory/logo.txt')).toBe('logo\n');
    if (process.platform !== 'win32')
      expect((await stat(path.join(first.root, 'run.sh'))).mode & 0o111).not.toBe(0);
    expect(await first.status()).toEqual(['', '']);
  });

  it('works when one server cannot be reached', async () => {
    const { folder, first, second } = await createPair();
    await second.write('src/second.js', '2\n');
    await second.send();
    await rename(folder.publicServer, `${folder.publicServer}.away`);
    expect((await first.receive()).result).toMatchObject({
      ...done,
      private: { status: 'received' },
      public: { status: 'failed' },
      notices: ['public-work-missing'],
    });
    expect(await first.read('src/second.js')).toBe('2\n');
    await rename(`${folder.publicServer}.away`, folder.publicServer);
    expect((await first.receive()).result).toMatchObject({ ...done, notices: [] });
    expect(await first.status()).toEqual(['', '']);
    expect((await first.send()).public.status).toBe('up-to-date');
  });

  it('closes the public side when a secret came with the public history', async () => {
    const { folder, first } = await createPair();
    const other = path.join(folder.directory, 'site');
    await okGit(folder.directory, 'clone', '-q', folder.publicServer, other);
    await writeFile(path.join(other, 'config.js'), `const token = '${FAKE.github}';\n`);
    await okGit(other, 'add', '.');
    await okGit(other, 'commit', '-q', '-m', 'Mistake on the site');
    await okGit(other, 'push', '-q', 'origin', 'HEAD');
    const { result } = await first.receive();
    if (result.status !== 'done') throw new Error('conflicts');
    expect(result.exposed.map(({ place }) => place)).toMatchObject([{ path: 'config.js' }]);
    expect(JSON.stringify(result)).not.toContain(FAKE.github);
    await first.reopen();
    expect(first.project.record.hold).toBe('history-exposed');
    await first.write('src/app.js', 'next\n');
    expect(await first.send()).toMatchObject({
      private: { status: 'sent' },
      public: { status: 'blocked' },
    });
    // Not by another program either.
    await first.git('commit', '-q', '-am', 'By hand');
    expect((await rawGit(first.root, 'push', 'origin', 'HEAD')).code).not.toBe(0);
  });

  it('does not send back commits that were removed from the public history', async () => {
    const { folder, first } = await createPair();
    await first.write('src/oops.js', 'oops\n');
    await first.send();
    const former = await first.git('rev-parse', 'HEAD');
    // Someone rewrote the history on the server.
    const tree = await okGit(folder.publicServer, 'rev-parse', 'main~1^{tree}');
    const args = ['-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'commit-tree', tree];
    const rewritten = await okGit(folder.publicServer, ...args, '-m', 'Rewritten');
    await okGit(folder.publicServer, 'update-ref', 'refs/heads/main', rewritten);
    const { result, pending } = await first.receive();
    expect(pending).toEqual([]);
    expect(result).toMatchObject({ ...done, notices: ['public-history-rewritten'] });
    expect(await first.git('rev-parse', 'HEAD')).toBe(rewritten);
    expect(await first.git('for-each-ref', 'refs/doublepush')).toContain(former);
  });
});
