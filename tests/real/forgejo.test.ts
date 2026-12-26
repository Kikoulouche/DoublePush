import { readFile, writeFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { MemorySecretStore } from '../../src/core/credentials/secretStore';
import { openProject } from '../../src/core/projects/project';
import { downloadProject, placeProject } from '../../src/core/projects/recover';
import { addProject } from '../../src/core/projects/setup';
import { retrySend, sendAll, type Servers } from '../../src/core/sync/send';
import { receiveAll } from '../../src/core/sync/receive';
import { Accounts } from '../../src/services/accounts';
import { createFolder } from '../helpers/folder';
import { okGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';
import { credentialHelper } from '../helpers/world';

/** Started by scripts/test-forgejo.mjs, against a real server in a temporary container. */
const url = process.env['TEST_FORGEJO_URL'] ?? '';
const token = process.env['TEST_FORGEJO_TOKEN'] ?? '';
const limited = process.env['TEST_FORGEJO_LIMITED_TOKEN'] ?? '';
const setVisibility = async (name: string, isPrivate: boolean): Promise<void> => {
  const response = await fetch(`${url}/api/v1/repos/tester/${name}`, {
    method: 'PATCH',
    headers: { Authorization: `token ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ private: isPrivate }),
  });
  expect(response.status).toBe(200);
};

describe('a real Forgejo', () => {
  it('receives a whole project, and stops receiving it once it is public', async () => {
    const folder = await createFolder();
    const accounts = new Accounts(`${folder.directory}/config`, new MemorySecretStore());
    const { account, test } = await accounts.add({
      kind: 'forgejo',
      url,
      token,
      allowInsecure: true,
    });
    expect(test).toEqual({ login: 'tester', missing: [] });
    const { provider } = await accounts.provider(account.id);
    const suffix = Date.now().toString(36);
    const home = await provider.create({ name: `shop-${suffix}`, private: true });
    const site = await provider.create({ name: `site-${suffix}`, private: false });
    expect(home).toMatchObject({ visibility: 'private', empty: true, canPush: true });
    expect(site.visibility).toBe('public');
    expect((await provider.list()).map((item) => item.name)).toContain(home.name);
    await expect(provider.create({ name: home.name, private: true })).rejects.toMatchObject({
      code: 'name-taken',
    });

    const { record } = await addProject(
      await folder.analyze(null),
      {
        ...folder.choices,
        privateUrl: home.url,
        publicUrl: site.url,
        privateAccount: account.id,
        publicAccount: account.id,
        gitignore: '.env\n',
      },
      folder.context,
    );
    const project = await openProject(record.id, folder.context);
    const servers = (): Servers => accounts.serversFor(project.record, site.url, credentialHelper);
    expect(await sendAll(project, servers(), { message: 'First' })).toMatchObject({
      private: { status: 'sent' },
      public: { status: 'sent' },
    });

    // What anyone can download holds no secret.
    const clone = `${folder.directory}/anyone`;
    await okGit(folder.directory, 'clone', '-q', site.url, clone);
    expect((await okGit(clone, 'ls-files')).split('\n')).toEqual(['.gitignore', 'src/app.js']);
    const file = async (path: string): Promise<string> =>
      (
        await fetch(`${url}/api/v1/repos/tester/${home.name}/raw/${path}`, {
          headers: { Authorization: `token ${token}` },
        })
      ).text();
    // Forgejo handles a push in the background, once it has answered.
    const eventually = (text: string): Promise<void> =>
      vi.waitFor(async () => {
        expect(await file('.env')).toContain(text);
      }, 10_000);
    await eventually(FAKE.envValue);

    await setVisibility(home.name, false);
    await folder.write('.env', 'NEW_SECRET=not-for-everyone\n');
    await folder.write('src/app.js', 'second');
    expect(await sendAll(project, servers(), { message: 'Second' })).toMatchObject({
      private: { status: 'failed', error: { code: 'not-private' } },
      public: { status: 'sent' },
    });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(await file('.env')).not.toContain('NEW_SECRET');
    await setVisibility(home.name, true);
    expect((await retrySend(project, servers())).private.status).toBe('sent');
    await eventually('NEW_SECRET');

    // Another computer gets the project back, works on it, and the first one receives that work.
    const context = { ...folder.context, dataDirectory: `${folder.directory}/data elsewhere` };
    const access = await accounts.publicAccess(account.id, home.url, credentialHelper);
    const { id, suggested } = await downloadProject(
      { privateUrl: home.url, allowInsecure: true, access },
      context,
    );
    expect(suggested?.name).toBe('Shop');
    const { record: copy } = await placeProject(
      id,
      {
        name: 'Shop',
        parent: folder.directory,
        folder: 'elsewhere',
        publicUrl: site.url,
        privateAccount: account.id,
        publicAccount: account.id,
        language: 'en',
      },
      {
        ...context,
        publicAccess: await accounts.publicAccess(account.id, site.url, credentialHelper),
      },
    );
    const other = await openProject(copy.id, context);
    const otherServers = accounts.serversFor(copy, site.url, credentialHelper);
    await writeFile(`${copy.root}/.env`, 'NEW_SECRET=not-for-everyone\nELSEWHERE=1\n');
    await writeFile(`${copy.root}/src/app.js`, 'third');
    expect(await sendAll(other, otherServers, { message: 'Third' })).toMatchObject({
      private: { status: 'sent' },
      public: { status: 'sent' },
    });
    const messages = { local: 'Local', merge: 'Join' };
    const { result } = await receiveAll(project, servers(), { messages });
    expect(result).toMatchObject({
      status: 'done',
      private: { status: 'received' },
      public: { status: 'received' },
    });
    expect(await readFile(`${folder.project}/.env`, 'utf8')).toContain('ELSEWHERE=1');
    expect(await readFile(`${folder.project}/src/app.js`, 'utf8')).toBe('third');
  });

  it('refuses a wrong token, and says which right is missing', async () => {
    const folder = await createFolder();
    const accounts = new Accounts(`${folder.directory}/config`, new MemorySecretStore());
    const account = { kind: 'forgejo', url, allowInsecure: true } as const;
    const error: unknown = await accounts
      .add({ ...account, token: 'wrong-token-123' })
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: 'authentication-failed' });
    expect(String(error)).not.toContain('wrong-token-123');
    await expect(accounts.add({ ...account, token: limited })).rejects.toMatchObject({
      code: 'missing-permission',
    });
  });
});
