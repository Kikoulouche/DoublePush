import { z } from 'zod';
import { RestProvider } from './api';
import { JsonClient } from './http';
import type { ConnectionTest } from './provider';

export interface ForgejoOptions {
  url: string;
  token: string;
  allowInsecure?: boolean | undefined;
  authority?: string | undefined;
}

/** Forgejo, and Gitea, which has the same API. */
export class ForgejoProvider extends RestProvider {
  readonly kind = 'forgejo';

  constructor(options: ForgejoOptions) {
    super(
      new JsonClient({
        ...options,
        url: `${options.url.replace(/\/+$/, '')}/api/v1`,
        scheme: 'token',
      }),
    );
  }

  gitUsername(login: string): string {
    return login;
  }

  protected page(number: number): string {
    return `/user/repos?limit=50&page=${number}`;
  }

  async test(): Promise<ConnectionTest> {
    const response = await this.client.request('GET', '/user');
    if (response.status !== 200) throw this.client.failure(response);
    const { login } = this.read(z.object({ login: z.string().min(1) }), response.body);
    // Forgejo does not say which rights a token has. Reading is all that can be tried safely.
    const repositories = await this.client.request('GET', '/user/repos?limit=1');
    return { login, missing: repositories.status === 200 ? [] : ['repository'] };
  }
}
