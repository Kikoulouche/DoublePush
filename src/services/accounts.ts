import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { SecretStore } from '../core/credentials/secretStore';
import type { Credentials } from '../core/credentials/server';
import { DoublePushError } from '../core/errors';
import type { ProjectRecord } from '../core/projects/record';
import type { PublicAccess } from '../core/projects/setup';
import type { HookRunner } from '../core/security/hookScript';
import type { Visibility } from '../core/security/visibility';
import { privateDirectory, readJson, writeAtomic, writeJson } from '../core/storage/files';
import type { Servers } from '../core/sync/send';
import { repositoryIdentity } from '../core/git/url';
import { ForgejoProvider } from './forgejo';
import { GitHubProvider } from './github';
import { isReadableByAnyone } from './anonymous';
import { repositoryOf, type ConnectionTest, type Provider } from './provider';

const accountSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['forgejo', 'github']),
  /** The address of the site. For GitHub, always https://github.com. */
  url: z.string().min(1),
  login: z.string().min(1),
  allowInsecure: z.boolean(),
  /** Certificate of an internal authority (PEM). */
  authority: z.string().nullable(),
  /** Name and e-mail of the commits sent with it. null: those of the whole application. */
  identity: z.strictObject({ name: z.string(), email: z.string() }).nullable().default(null),
});

export type Account = z.infer<typeof accountSchema>;

const fileSchema = z.strictObject({ version: z.literal(1), accounts: z.array(accountSchema) });

export interface NewAccount {
  kind: Account['kind'];
  url?: string;
  token: string;
  allowInsecure?: boolean;
  authority?: string;
}

export const GITHUB_URL = 'https://github.com';

type ProviderFactory = (
  account: Omit<Account, 'id' | 'login' | 'identity'>,
  token: string,
) => Provider;

const createProvider: ProviderFactory = (account, token) =>
  account.kind === 'github'
    ? new GitHubProvider({ token })
    : new ForgejoProvider({
        url: account.url,
        token,
        allowInsecure: account.allowInsecure,
        authority: account.authority ?? undefined,
      });

/** The accounts of the user. Tokens are never written here: they go to the secret store. */
export class Accounts {
  private readonly file: string;
  private readonly secrets: SecretStore;
  private readonly factory: ProviderFactory;

  constructor(
    configDirectory: string,
    secrets: SecretStore,
    factory: ProviderFactory = createProvider,
  ) {
    this.file = path.join(configDirectory, 'comptes.json');
    this.secrets = secrets;
    this.factory = factory;
  }

  async list(): Promise<Account[]> {
    return (await readJson(this.file, fileSchema))?.accounts ?? [];
  }

  /** Adds an account once its token has been tried, and tells which rights are missing. */
  async add(options: NewAccount): Promise<{ account: Account; test: ConnectionTest }> {
    const base = {
      kind: options.kind,
      url: options.kind === 'github' ? GITHUB_URL : (options.url ?? '').replace(/\/+$/, ''),
      allowInsecure: options.allowInsecure ?? false,
      authority: options.authority ?? null,
    };
    const token = options.token.trim();
    const test = await this.factory(base, token).test();
    const account: Account = { ...base, id: randomUUID(), login: test.login, identity: null };
    await this.secrets.set(account.id, token);
    await this.save([...(await this.list()), account]);
    return { account, test };
  }

  /** Replaces the token of an account, once tried. It must belong to the same user. */
  async renew(id: string, newToken: string): Promise<ConnectionTest> {
    const account = (await this.list()).find((item) => item.id === id);
    if (!account) throw new DoublePushError('authentication-failed', 'Unknown account.');
    const token = newToken.trim();
    const test = await this.factory(account, token).test();
    if (test.login !== account.login)
      throw new DoublePushError('wrong-destination', 'This token belongs to another user.');
    await this.secrets.set(id, token);
    return test;
  }

  async setIdentity(id: string, identity: Account['identity']): Promise<void> {
    const accounts = await this.list();
    if (!accounts.some((account) => account.id === id))
      throw new DoublePushError('invalid-input', 'Unknown account.');
    await this.save(accounts.map((item) => (item.id === id ? { ...item, identity } : item)));
  }

  /** The account made for the server of an address, if there is one. */
  async matching(url: string): Promise<Account | undefined> {
    if (!/^https?:/i.test(url) || !URL.canParse(url)) return undefined;
    const { origin } = new URL(url);
    return (await this.list()).find((account) => new URL(account.url).origin === origin);
  }

  async hasToken(id: string): Promise<boolean> {
    return (await this.secrets.get(id)) !== undefined;
  }

  async remove(id: string): Promise<void> {
    await this.save((await this.list()).filter((account) => account.id !== id));
    await this.secrets.delete(id);
    await rm(path.join(path.dirname(this.file), `autorite-${id}.pem`), { force: true });
  }

  async provider(id: string): Promise<{ account: Account; provider: Provider; token: string }> {
    const account = (await this.list()).find((item) => item.id === id);
    if (!account) throw new DoublePushError('authentication-failed', 'Unknown account.');
    const token = await this.secrets.get(id);
    if (token === undefined)
      throw new DoublePushError('authentication-failed', 'The token must be entered again.');
    return { account, token, provider: this.factory(account, token) };
  }

  private async save(accounts: Account[]): Promise<void> {
    await privateDirectory(path.dirname(this.file));
    await writeJson(this.file, { version: 1, accounts });
  }

  /** What Git needs to reach a repository with an account. */
  private async credentials(id: string, url: string): Promise<Credentials> {
    const { account, provider, token } = await this.provider(id);
    // A token is only ever sent to the server it was made for.
    if (/^https?:/i.test(url) && new URL(url).origin !== new URL(account.url).origin)
      throw new DoublePushError('wrong-destination', 'This account belongs to another server.');
    let authorityFile: string | undefined;
    if (account.authority !== null) {
      // Git only reads it from a file. A certificate is not a secret.
      authorityFile = path.join(path.dirname(this.file), `autorite-${account.id}.pem`);
      await writeAtomic(authorityFile, account.authority);
    }
    return { url, username: provider.gitUsername(account.login), token, authorityFile };
  }

  /** To prepare a project whose public repository needs an account. */
  async publicAccess(id: string, url: string, helper: HookRunner): Promise<PublicAccess> {
    const { username, token, authorityFile } = await this.credentials(id, url);
    return { username, token, authorityFile, helper };
  }

  /** How to reach both servers of a project. `publicUrl`: the address of its public remote. */
  serversFor(record: ProjectRecord, publicUrl: string | undefined, helper: HookRunner): Servers {
    const { accounts, privateUrl } = record;
    const [privateId, publicId] = [accounts.private, accounts.public];
    const servers: Servers = { helper, visibility: () => this.visibility(record) };
    if (privateId !== null)
      servers.privateCredentials = () => this.credentials(privateId, privateUrl);
    if (publicId !== null && publicUrl !== undefined)
      servers.publicCredentials = () => this.credentials(publicId, publicUrl);
    return servers;
  }

  /** Barrier 7. With an account the server decides; without one, the user's word is checked. */
  private async visibility(record: ProjectRecord): Promise<Visibility> {
    const { privateUrl } = record;
    if (record.accounts.private === null) {
      if (!record.privateConfirmed) return 'unknown';
      if (!record.allowInsecure && (await isReadableByAnyone(privateUrl))) return 'public';
      return 'private';
    }
    const { account, provider } = await this.provider(record.accounts.private);
    const reference = repositoryOf(privateUrl);
    if (!reference) return 'unknown';
    const found = await provider.get(reference);
    // The answer must be about the repository that will really receive the files.
    const site = repositoryIdentity(`${account.url}/${found.owner}/${found.name}`, '/');
    const target = repositoryIdentity(privateUrl, '/');
    const same = [site, repositoryIdentity(found.url, '/'), repositoryIdentity(found.sshUrl, '/')];
    return same.includes(target) ? found.visibility : 'unknown';
  }
}
