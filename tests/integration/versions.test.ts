import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { GitHubProvider } from '../../src/services/github';
import { createFolder } from '../helpers/folder';
import { startForge } from '../helpers/forge';
import { okGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';
import { createService, type TestService } from '../helpers/service';

const tags = async (folder: string): Promise<string[]> =>
  (await okGit(folder, 'tag', '--list')).trim().split('\n').filter(Boolean);
const commitOf = async (folder: string, name: string): Promise<string> =>
  (await okGit(folder, 'rev-parse', `${name}^{commit}`)).trim();

async function sent(): Promise<{ test: TestService; id: string }> {
  const test = await createService();
  const { id } = await test.add();
  await test.call('project.send', { id, message: 'feat: a shop' });
  return { test, id };
}

async function tagged(): Promise<{ test: TestService; id: string }> {
  const { test, id } = await sent();
  await test.call('project.createVersion', { id, name: 'v0.1.0' });
  return { test, id };
}

/** Attaches files, and gives back how they are shown. */
async function attach(
  test: TestService,
  id: string,
  files: Record<string, string | Buffer>,
): Promise<
  ReturnType<typeof test.call<'project.chooseAssets'>> extends Promise<infer T> ? T : never
> {
  const folder = path.join(test.folder.directory, 'built');
  await mkdir(folder, { recursive: true });
  test.world.files = [];
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(folder, name), content);
    test.world.files.push(path.join(folder, name));
  }
  return test.call('project.chooseAssets', { id });
}

const draft = (id: string, change: object = {}) => ({
  id,
  tag: 'v0.1.0',
  title: 'First',
  notes: '- a shop',
  vouched: [],
  ...change,
});

describe('a version', () => {
  it('names the public commit, and the private one that goes with it', async () => {
    const { test, id } = await sent();
    const before = await test.call('project.versions', { id });
    expect(before).toMatchObject({ suggested: 'v0.1.0', tags: [], named: null, failure: null });
    const made = await test.call('project.createVersion', { id, name: 'v0.1.0' });
    expect([made.public.status, made.private.status]).toEqual(['sent', 'sent']);
    for (const forge of [test.home, test.site]) {
      expect(await tags(forge.folder())).toEqual(['v0.1.0']);
      expect(await commitOf(forge.folder(), 'v0.1.0')).toBe(await commitOf(forge.folder(), 'main'));
    }
    const seen = await okGit(test.site.folder(), 'cat-file', '-p', 'v0.1.0');
    expect(seen).not.toContain(await commitOf(test.home.folder(), 'main'));

    await test.folder.write('src/app.js', 'fixed\n');
    await test.call('project.send', { id, message: 'fix(cart): the total' });
    const next = await test.call('project.versions', { id });
    expect(next.suggested).toBe('v0.1.1');
    expect(next.notes).toBe('## Fixes\n\n- the total');
    expect(next.tags.map(({ name }) => name)).toEqual(['v0.1.0']);
  });

  it('never moves once it exists', async () => {
    const { test, id } = await tagged();
    const first = await commitOf(test.site.folder(), 'v0.1.0');
    // The same call only finishes what was not done.
    const again = await test.call('project.createVersion', { id, name: 'v0.1.0' });
    expect([again.public.status, again.private.status]).toEqual(['up-to-date', 'up-to-date']);
    await test.folder.write('a.txt', 'a');
    await test.call('project.send', { id, message: 'x' });
    expect((await test.fails('project.createVersion', { id, name: 'v0.1.0' })).code).toBe(
      'tag-exists',
    );
    // Made by somebody else, and unknown here.
    await okGit(test.site.folder(), 'tag', 'v0.2.0', first);
    expect((await test.fails('project.createVersion', { id, name: 'v0.2.0' })).code).toBe(
      'tag-exists',
    );
    expect(await commitOf(test.site.folder(), 'v0.1.0')).toBe(first);
    expect(await commitOf(test.site.folder(), 'v0.2.0')).toBe(first);
    expect(await tags(test.home.folder())).toEqual(['v0.1.0']);
  });

  it('is only for what is online', async () => {
    const { test, id } = await sent();
    await test.folder.write('a.txt', 'a');
    await test.folder.git('add', 'a.txt');
    await test.folder.git('commit', '-q', '-m', 'not sent');
    expect((await test.fails('project.createVersion', { id, name: 'v0.1.0' })).code).toBe(
      'release-unsent',
    );
    expect(await tags(test.site.folder())).toEqual([]);
    expect(await tags(test.folder.project)).toEqual([]);
    for (const name of ['1.0', '--delete', 'v1.0.0:refs/heads/main', 'v01.0.0', '-v1.0.0'])
      expect((await test.fails('project.createVersion', { id, name })).code, name).toBe(
        'invalid-input',
      );
  });

  it('finishes on the private side once its server is back', async () => {
    const { test, id } = await sent();
    test.home.down = true;
    const made = await test.call('project.createVersion', { id, name: 'v0.1.0' });
    expect(made.public.status).toBe('sent');
    expect(made.private.failure?.code).toBe('server-unreachable');
    test.home.down = false;
    const again = await test.call('project.createVersion', { id, name: 'v0.1.0' });
    expect([again.public.status, again.private.status]).toEqual(['up-to-date', 'sent']);
    expect(await tags(test.home.folder())).toEqual(['v0.1.0']);
  });
});

describe('the page of a version', () => {
  it('starts as a draft, with its files, then is published', async () => {
    const { test, id } = await tagged();
    const assets = await attach(test, id, { 'shop.txt': 'hello', 'shop.bin': Buffer.from([0, 1]) });
    expect(assets.map(({ name, opaque }) => [name, opaque])).toEqual([
      ['shop.txt', false],
      ['shop.bin', true],
    ]);
    expect(JSON.stringify(assets)).not.toContain(test.folder.directory);
    // Somebody must vouch for what cannot be read.
    expect((await test.fails('project.draftRelease', draft(id))).code).toBe('check-failed');
    expect(test.site.releases).toEqual([]);
    const vouched = assets.filter(({ opaque }) => opaque).map((asset) => asset.id);
    const made = await test.call('project.draftRelease', draft(id, { vouched }));
    if (!('release' in made)) throw new Error('refused');
    expect(test.site.releases).toMatchObject([
      {
        tag_name: 'v0.1.0',
        draft: true,
        prerelease: false,
        assets: [
          { name: 'shop.txt', content: 'hello' },
          { name: 'shop.bin', content: '\0\u0001' },
        ],
      },
    ]);
    expect((await test.fails('project.draftRelease', draft(id))).code).toBe('release-exists');

    const release = made.release.id;
    const text = { id, release, title: 'First', notes: '- a shop, and more' };
    await test.call('project.publishRelease', text);
    expect(test.site.releases[0]).toMatchObject({ draft: false, body: '- a shop, and more' });
    expect(test.home.releases).toEqual([]);
    await test.call('project.releasePage', { id, release });
    expect(test.opened.at(-1)).toBe(test.site.releases[0]?.html_url);
    const [page] = test.site.releases;
    if (page) page.html_url = 'https://elsewhere.invalid/';
    expect((await test.fails('project.releasePage', { id, release })).code).toBe(
      'wrong-destination',
    );
  });

  it('is blocked by a secret, in its notes, its title or its files', async () => {
    const { test, id } = await tagged();
    for (const change of [
      { notes: `- use ${FAKE.envValue}` },
      { title: FAKE.envValue },
      { notes: FAKE.github },
    ]) {
      const outcome = await test.call('project.draftRelease', draft(id, change));
      expect('findings' in outcome && outcome.findings.length, JSON.stringify(change)).toBe(1);
    }
    const dropAll = async (): Promise<void> => {
      for (const { id: asset } of await attach(test, id, {}))
        await test.call('project.dropAsset', { id, asset });
    };
    for (const [name, content] of [
      ['config.js', `key = "${FAKE.envValue}"`],
      ['.env', 'A=1'],
      ['config.js.gz', gzipSync(`key = "${FAKE.envValue}"`)],
    ] as const) {
      const [asset] = await attach(test, id, { [name]: content });
      expect(asset?.findings.length, name).toBeGreaterThan(0);
      const vouched = asset ? [asset.id] : [];
      const outcome = await test.call('project.draftRelease', draft(id, { vouched }));
      expect('findings' in outcome, name).toBe(true);
      await dropAll();
    }
    expect(test.site.releases).toEqual([]);

    const made = await test.call('project.draftRelease', draft(id));
    if (!('release' in made)) throw new Error('refused');
    const notes = `- use ${FAKE.envValue}`;
    const text = { id, release: made.release.id, title: 'First', notes };
    expect('findings' in (await test.call('project.publishRelease', text))).toBe(true);
    expect(test.site.releases[0]).toMatchObject({ draft: true, body: '- a shop' });
  });

  it('looks inside of the archives', async () => {
    const { test, id } = await tagged();
    const folder = path.join(test.folder.directory, 'packed');
    await mkdir(path.join(folder, 'app'), { recursive: true });
    await writeFile(path.join(folder, 'app', '.env.production'), 'A=1\n');
    const run = promisify(execFile);
    await run('tar', ['-czf', 'app.tgz', 'app'], { cwd: folder });
    test.world.files = [path.join(folder, 'app.tgz')];
    const [asset] = await test.call('project.chooseAssets', { id });
    expect(asset?.findings.length).toBeGreaterThan(0);
    expect(JSON.stringify(asset?.findings)).toContain('.env.production');
  });

  it('reads the files again right before they leave', async () => {
    const { test, id } = await tagged();
    await attach(test, id, { 'shop.txt': 'hello' });
    const [file = ''] = test.world.files;
    await writeFile(file, FAKE.envValue);
    expect('findings' in (await test.call('project.draftRelease', draft(id)))).toBe(true);
    expect(test.site.releases).toEqual([]);
  });

  it('is not made for a version that is not online', async () => {
    const { test, id } = await sent();
    await test.folder.git('tag', 'v0.1.0');
    expect((await test.fails('project.draftRelease', draft(id))).code).toBe('release-unsent');
    expect(test.site.releases).toEqual([]);
  });

  it('works with the addresses of GitHub too', async () => {
    const { directory } = await createFolder();
    const forge = await startForge(directory, 'github');
    await forge.create('shop', false);
    const url = `${forge.url}/api`;
    const github = new GitHubProvider({
      ...{ url, uploads: url, token: forge.token, allowInsecure: true },
    });
    const repository = { owner: 'me', name: 'shop' };
    const text = { tag: 'v1.0.0-beta.1', name: 'Beta', notes: 'x', prerelease: true };
    const made = await github.draftRelease(repository, text);
    await github.attach(repository, made.id, { name: 'a b.txt', content: Buffer.from('hello') });
    expect(forge.releases[0]?.assets).toMatchObject([{ name: 'a b.txt', content: 'hello' }]);
    await github.publishRelease(repository, made.id, { name: 'Beta', notes: 'y' });
    expect((await github.releases(repository))[0]).toMatchObject({ draft: false, notes: 'y' });
  });
});
