import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemorySecretStore } from '../../src/core/credentials/secretStore';
import { openProject, type Project } from '../../src/core/projects/project';
import { addProject, type SetupChoices } from '../../src/core/projects/setup';
import type { HookRunner } from '../../src/core/security/hookScript';
import {
  retrySend,
  sendAll,
  type SendOptions,
  type SendResult,
  type Servers,
} from '../../src/core/sync/send';
import { Accounts } from '../../src/services/accounts';
import { ForgejoProvider } from '../../src/services/forgejo';
import { GitHubProvider } from '../../src/services/github';
import { startForge, type Forge } from './forge';
import { createFolder, type Folder } from './folder';

export const credentialHelper: HookRunner = {
  command: process.execPath,
  args: [fileURLToPath(new URL('../../out/credential.mjs', import.meta.url))],
};

/** A project, a private and a public service, with an account on each. */
export interface World {
  folder: Folder;
  forgejo: Forge;
  github: Forge;
  accounts: Accounts;
  project: Project;
  servers: () => Promise<Servers>;
  send: (options?: Partial<SendOptions>) => Promise<SendResult>;
  retry: () => Promise<SendResult>;
}

export function createAccounts(folder: Folder, github: Forge | undefined): Accounts {
  return new Accounts(
    path.join(folder.directory, 'config'),
    new MemorySecretStore(),
    ({ kind, url, allowInsecure, authority }, token) =>
      kind === 'forgejo'
        ? new ForgejoProvider({ url, token, allowInsecure, authority: authority ?? undefined })
        : new GitHubProvider({ url: `${github?.url ?? ''}/api`, token, allowInsecure: true }),
  );
}

export async function createWorld(
  create: () => Promise<Folder> = createFolder,
  extra: Partial<SetupChoices> = {},
): Promise<World> {
  const folder = await create();
  const forgejo = await startForge(folder.directory, 'forgejo');
  // Reached as "Forgejo" would be, because the address of github.com cannot be redirected here.
  const github = await startForge(folder.directory, 'forgejo-public');
  await forgejo.create('shop', true);
  await github.create('shop-public', false);
  const accounts = createAccounts(folder, github);
  const allowInsecure = true;
  const home = { kind: 'forgejo', url: forgejo.url, token: forgejo.token, allowInsecure } as const;
  const away = { kind: 'forgejo', url: github.url, token: github.token, allowInsecure } as const;
  const privateAccount = (await accounts.add(home)).account.id;
  const publicAccount = (await accounts.add(away)).account.id;

  const { record } = await addProject(
    await folder.analyze(null),
    {
      ...folder.choices,
      privateUrl: forgejo.repositoryUrl(),
      publicUrl: github.repositoryUrl(),
      privateAccount,
      publicAccount,
      gitignore: '.env\n',
      ...extra,
    },
    folder.context,
  );
  const project = await openProject(record.id, folder.context);
  const servers = (): Promise<Servers> =>
    accounts.serversFor(project.record, github.repositoryUrl(), credentialHelper);
  return {
    folder,
    forgejo,
    github,
    accounts,
    project,
    servers,
    send: async (options = {}) =>
      sendAll(project, await servers(), { message: 'Update', ...options }),
    retry: async () => retrySend(project, await servers()),
  };
}
