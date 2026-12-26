import { readFile } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { assertPrivate } from '../../src/core/security/visibility';
import { isReadableByAnyone } from '../../src/services/anonymous';
import { ForgejoProvider } from '../../src/services/forgejo';
import { GitHubProvider } from '../../src/services/github';
import { isRepositoryName, repositoryOf, type Provider } from '../../src/services/provider';
import { startForge, type Forge } from '../helpers/forge';
import { createFolder } from '../helpers/folder';
import { temporaryDirectory } from '../helpers/sandbox';
import { createAccounts } from '../helpers/world';

const providerOf = (forge: Forge, kind: 'forgejo' | 'github', token = forge.token): Provider =>
  kind === 'forgejo'
    ? new ForgejoProvider({ url: forge.url, token, allowInsecure: true })
    : new GitHubProvider({ url: `${forge.url}/api`, token, allowInsecure: true });

describe.each(['forgejo', 'github'] as const)('%s', (kind) => {
  it('tests, lists, creates and reads', async () => {
    const forge = await startForge(await temporaryDirectory(), kind);
    const provider = providerOf(forge, kind);
    expect(await provider.test()).toEqual({ login: 'me', missing: [] });
    expect(await provider.list()).toEqual([]);
    const created = await provider.create({ name: 'shop', private: true });
    expect(created).toMatchObject({
      owner: 'me',
      name: 'shop',
      visibility: 'private',
      empty: true,
    });
    expect(await provider.list()).toEqual([created]);
    await expect(provider.create({ name: 'shop', private: true })).rejects.toMatchObject({
      code: 'name-taken',
    });
    forge.setPrivate('shop', false);
    expect(await provider.readVisibility({ owner: 'me', name: 'shop' })).toBe('public');
    await expect(provider.get({ owner: 'me', name: 'none' })).rejects.toMatchObject({
      code: 'repository-missing',
    });
  });

  it('never repeats a refused token', async () => {
    const forge = await startForge(await temporaryDirectory(), kind);
    const token = ['wrong', 'token', '987654'].join('-');
    const error: unknown = await providerOf(forge, kind, token)
      .test()
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: 'authentication-failed' });
    expect(String(error)).not.toContain(token);
  });
});

it('tells which rights a classic GitHub token lacks', async () => {
  const forge = await startForge(await temporaryDirectory(), 'github');
  forge.scopes = 'repo, read:org';
  expect((await providerOf(forge, 'github').test()).missing).toEqual(['workflow']);
});

describe('an unexpected answer', () => {
  async function ask(listener: RequestListener): Promise<unknown> {
    const server = createServer(listener);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => {
      server.close();
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const provider = new ForgejoProvider({ url, token: 'fake', allowInsecure: true });
    return assertPrivate(() => provider.readVisibility({ owner: 'me', name: 'app' })).then(
      () => 'private',
      () => 'refused',
    );
  }
  const repository = {
    name: 'app',
    owner: { login: 'me' },
    private: true,
    clone_url: '',
    ssh_url: '',
  };
  const say =
    (status: number, body: unknown, headers = {}): RequestListener =>
    (_, response) => {
      response.writeHead(status, headers);
      response.end(typeof body === 'string' ? body : JSON.stringify(body));
    };

  it('never counts as private', async () => {
    expect(await ask(say(200, repository))).toBe('private');
    for (const listener of [
      say(200, { ...repository, private: false }),
      say(200, { ...repository, private: 'true' }),
      say(200, { ...repository, name: 'other' }),
      say(200, '<html>'),
      say(200, ''),
      say(500, repository),
      say(301, repository, { Location: '/elsewhere' }),
    ])
      expect(await ask(listener)).toBe('refused');
  });
});

describe('addresses and names', () => {
  it('finds the owner and the name', () => {
    for (const url of [
      'https://forge.example/git/me/app.git',
      'ssh://git@forge.example:2222/me/app.git',
      'git@forge.example:me/app',
      'https://forge.example/me/app/',
    ])
      expect(repositoryOf(url), url).toEqual({ owner: 'me', name: 'app' });
    expect(repositoryOf('https://forge.example/')).toBeUndefined();
  });

  it('refuses names that would change the address', () => {
    expect(['my-app', 'App_2.0'].every(isRepositoryName)).toBe(true);
    expect(['', '..', 'a/b', 'a.git', 'é', 'a b'].some(isRepositoryName)).toBe(false);
  });

  it('refuses plain HTTP unless agreed', () => {
    expect(() => new ForgejoProvider({ url: 'http://forge.example', token: 'x' })).toThrow();
    expect(() => new ForgejoProvider({ url: 'https://me:pw@forge.example', token: 'x' })).toThrow();
    expect(() => new ForgejoProvider({ url: 'https://forge.example', token: 'a\nb' })).toThrow();
  });
});

it('recognises a repository anyone can read', async () => {
  const forge = await startForge(await temporaryDirectory(), 'forgejo');
  await forge.create('open', false);
  await forge.create('closed', true);
  expect(await isReadableByAnyone(forge.repositoryUrl('open'))).toBe(true);
  expect(await isReadableByAnyone(forge.repositoryUrl('closed'))).toBe(false);
});

it('stores accounts without their token, and only gives it to their server', async () => {
  const folder = await createFolder();
  const forge = await startForge(folder.directory, 'forgejo');
  const accounts = createAccounts(folder, undefined);
  const { account } = await accounts.add({
    kind: 'forgejo',
    url: `${forge.url}/`,
    token: ` ${forge.token}\n`,
    allowInsecure: true,
  });
  expect(account).toMatchObject({ login: 'me', url: forge.url });
  const file = path.join(folder.directory, 'config', 'comptes.json');
  expect(await readFile(file, 'utf8')).not.toContain(forge.token);
  const helper = { command: 'x', args: [] };
  await expect(
    accounts.publicAccess(account.id, 'https://elsewhere.example/me/app.git', helper),
  ).rejects.toMatchObject({ code: 'wrong-destination' });
  await accounts.remove(account.id);
  await expect(accounts.provider(account.id)).rejects.toThrow();
});
