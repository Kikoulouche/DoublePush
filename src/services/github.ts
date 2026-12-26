import { z } from 'zod';
import { RestProvider } from './api';
import { JsonClient } from './http';
import type { ConnectionTest } from './provider';

export class GitHubProvider extends RestProvider {
  readonly kind = 'github';

  /** `url` and `allowInsecure` are for the tests. */
  constructor(options: { token: string; url?: string; allowInsecure?: boolean }) {
    super(
      new JsonClient({
        url: options.url ?? 'https://api.github.com',
        token: options.token,
        scheme: 'Bearer',
        allowInsecure: options.allowInsecure,
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
        },
      }),
    );
  }

  gitUsername(): string {
    return 'x-access-token';
  }

  protected page(number: number): string {
    return `/user/repos?per_page=100&page=${number}&sort=pushed`;
  }

  async test(): Promise<ConnectionTest> {
    const response = await this.client.request('GET', '/user');
    if (response.status !== 200) throw this.client.failure(response);
    const { login } = this.read(z.object({ login: z.string().min(1) }), response.body);
    // Only classic tokens announce their rights. "workflow" is needed to send GitHub Actions.
    const header = response.headers['x-oauth-scopes'];
    if (typeof header !== 'string') return { login, missing: [] };
    const scopes = new Set(header.split(',').map((scope) => scope.trim()));
    return { login, missing: ['repo', 'workflow'].filter((scope) => !scopes.has(scope)) };
  }
}
