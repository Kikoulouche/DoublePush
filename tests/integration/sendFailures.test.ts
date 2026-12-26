import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkServers, failedSides } from '../../src/core/sync/send';
import { exists } from '../../src/core/projects/copy';
import { openProject } from '../../src/core/projects/project';
import { allObjects, filesOf, okGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';
import { createWorld, type World } from '../helpers/world';

const log = (world: World, side: 'forgejo' | 'github'): Promise<string> =>
  okGit(world[side].folder(), 'log', '--format=%s', 'main');

describe('one server out of two', () => {
  it.each([
    ['private', 'forgejo', 'public', 'github'],
    ['public', 'github', 'private', 'forgejo'],
  ] as const)(
    'is down: %s. The other side goes, then only this one is retried',
    async (...names) => {
      const [side, server, otherSide, other] = names;
      const world = await createWorld();
      world[server].down = true;
      const result = await world.send({ message: 'First' });
      expect(result[side]).toMatchObject({
        status: 'failed',
        error: { code: 'server-unreachable' },
      });
      expect(result[otherSide].status).toBe('sent');
      expect(await log(world, other)).toBe('First');

      // Still down.
      expect((await world.retry())[side].status).toBe('failed');
      // Back, after a restart of the application.
      world[server].down = false;
      const reopened = await openProject(world.project.record.id, world.folder.context);
      expect(await failedSides(reopened)).toEqual([side]);
      world[other].requests.length = 0;
      const retried = await world.retry();
      expect(retried[side].status).toBe('sent');
      expect(retried[otherSide].status).toBe('skipped');
      expect(world[other].requests).toEqual([]);
      expect(await log(world, server)).toBe('First');
      expect(await failedSides(reopened)).toEqual([]);
      expect((await world.retry())[side].status).toBe('skipped');
    },
  );

  it('refuses the token, and the message does not contain it', async () => {
    const world = await createWorld();
    const servers = world.servers();
    const { privateCredentials } = servers;
    if (typeof privateCredentials !== 'function') throw new Error('expected credentials');
    const token = 'a-token-that-expired';
    const { sendAll } = await import('../../src/core/sync/send');
    const result = await sendAll(
      world.project,
      { ...servers, privateCredentials: { ...(await privateCredentials()), token } },
      { message: 'x' },
    );
    expect(result.private.error?.code).toBe('authentication-failed');
    expect(result.public.status).toBe('sent');
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it('no longer has the repository', async () => {
    const world = await createWorld();
    const { rm } = await import('node:fs/promises');
    await rm(world.github.folder(), { recursive: true });
    const result = await world.send();
    expect(result.private.status).toBe('sent');
    expect(result.public).toMatchObject({
      status: 'failed',
      error: { code: 'repository-missing' },
    });
  });

  it('has newer commits: nothing is overwritten, and the user is told', async () => {
    const world = await createWorld();
    await world.send({ message: 'First' });
    const other = path.join(world.folder.directory, 'other');
    for (const server of ['github', 'forgejo'] as const) {
      const clone = `${other}-${server}`;
      await okGit(world.folder.directory, 'clone', '-q', world[server].folder(), clone);
      await okGit(clone, 'commit', '-q', '--allow-empty', '-m', 'Elsewhere');
      await okGit(clone, 'push', '-q', 'origin', 'main');
    }
    expect(await checkServers(world.project, world.servers())).toMatchObject({
      private: { relation: 'behind' },
      public: { relation: 'behind' },
    });
    await world.folder.write('src/app.js', 'changed');
    const result = await world.send({ message: 'Second' });
    expect(result).toMatchObject({ private: { status: 'behind' }, public: { status: 'behind' } });
    expect(await log(world, 'github')).toBe('Elsewhere\nFirst');
    expect(await log(world, 'forgejo')).toBe('Elsewhere\nFirst');
    // No public commit on top of an old state; the private side did save the work.
    expect(await world.folder.git('log', '--format=%s')).toBe('First');
    expect(await world.project.complete.head()).not.toBe(
      await okGit(world.forgejo.folder(), 'rev-parse', 'main~1'),
    );
  });
});

describe('a private repository that became public', () => {
  it('receives nothing, while the public side goes on', async () => {
    const world = await createWorld();
    world.forgejo.setPrivate('shop', false);
    const result = await world.send();
    expect(result.private).toMatchObject({ status: 'failed', error: { code: 'not-private' } });
    expect(result.public.status).toBe('sent');
    expect((await allObjects(world.forgejo.folder())).length).toBe(0);
    world.forgejo.setPrivate('shop', true);
    expect((await world.retry()).private.status).toBe('sent');
  });
});

describe('a server without a known service', () => {
  it('needs the word of the user, and is refused if anyone can read it', async () => {
    const world = await createWorld();
    const { record } = world.project;
    const visibility = async (change: object): Promise<string> =>
      world.accounts
        .serversFor(
          { ...record, accounts: { private: null, public: null }, ...change },
          undefined,
          { command: '', args: [] },
        )
        .visibility();
    expect(await visibility({})).toBe('unknown');
    const confirmed = { privateConfirmed: true, allowInsecure: false };
    expect(await visibility(confirmed)).toBe('private');
    world.forgejo.setPrivate('shop', false);
    expect(await visibility(confirmed)).toBe('public');
  });
});

describe('a blocked public side', () => {
  it('does not stop the private one, and commits nothing', async () => {
    const world = await createWorld();
    await world.send({ message: 'First' });
    await world.folder.write('src/app.js', `x = '${FAKE.envValue}'`);
    const result = await world.send({ message: 'Second' });
    expect(result.private.status).toBe('sent');
    expect(result.public.status).toBe('blocked');
    expect(result.public.findings).toHaveLength(1);
    expect(await log(world, 'github')).toBe('First');
    expect(await log(world, 'forgejo')).toBe('Second\nFirst');
    expect((await allObjects(world.folder.project)).includes(FAKE.envValue)).toBe(false);
  });
});

describe('what a crash left', () => {
  it('is cleaned: lock of the complete repository, copies of the index', async () => {
    const world = await createWorld();
    const lock = path.join(world.project.complete.gitDir, 'index.lock');
    await writeFile(lock, '');
    const copy = path.join(world.folder.project, '.git', 'index.doublepush-x');
    await writeFile(copy, '');
    if (process.platform !== 'linux') {
      const { utimes } = await import('node:fs/promises');
      await utimes(lock, 0, 0);
    }
    expect((await world.send()).private.status).toBe('sent');
    expect(await exists(lock)).toBe(false);
    expect(await exists(copy)).toBe(false);
    expect(await filesOf(world.forgejo.folder())).toContain('.env');
  });
});

describe('a cancelled send', () => {
  it('stops, and the next one catches up', async () => {
    const world = await createWorld();
    const controller = new AbortController();
    const result = await world.send({
      message: 'First',
      signal: controller.signal,
      onStep: (step) => {
        if (step === 'sending-private') controller.abort();
      },
    });
    expect(result.private.error?.code).toBe('aborted');
    expect(result.public.status).toBe('failed');
    expect(await world.retry()).toMatchObject({
      private: { status: 'sent' },
      public: { status: 'sent' },
    });
    expect(await log(world, 'github')).toBe('First');
  });
});
