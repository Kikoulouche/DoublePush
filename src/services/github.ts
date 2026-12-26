import { z } from 'zod';
import { RestProvider } from './api';
import { JsonClient } from './http';
import type { ConnectionTest, RepositoryRef } from './provider';

export class GitHubProvider extends RestProvider {
  readonly kind = 'github';

  /** Files are received by another server than the rest. */
  private readonly uploads: JsonClient;

  /** `url`, `uploads` and `allowInsecure` are for the tests. */
  constructor(options: { token: string; url?: string; uploads?: string; allowInsecure?: boolean }) {
    const client = (url: string): JsonClient =>
      new JsonClient({
        url,
        token: options.token,
        scheme: 'Bearer',
        allowInsecure: options.allowInsecure,
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
        },
      });
    super(client(options.url ?? 'https://api.github.com'));
    this.uploads = client(options.uploads ?? 'https://uploads.github.com');
  }

  async attach(
    repository: RepositoryRef,
    release: number,
    file: { name: string; content: Buffer; signal?: AbortSignal | undefined },
  ): Promise<void> {
    const path = `${this.location(repository)}/releases/${release}/assets`;
    const response = await this.uploads.upload(`${path}?name=${encodeURIComponent(file.name)}`, {
      content: file.content,
      type: 'application/octet-stream',
      signal: file.signal,
    });
    if (response.status !== 201) throw this.client.failure(response);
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
