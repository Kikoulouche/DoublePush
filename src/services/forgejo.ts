import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RestProvider } from './api';
import { JsonClient } from './http';
import type { ConnectionTest, RepositoryRef } from './provider';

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

  /** As a web form would: Gitea does not know any other way. */
  async attach(
    repository: RepositoryRef,
    release: number,
    file: { name: string; content: Buffer; signal?: AbortSignal | undefined },
  ): Promise<void> {
    const boundary = `doublepush-${randomUUID()}`;
    const head =
      `--${boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="file"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\n';
    const parts = [Buffer.from(head), file.content, Buffer.from(`\r\n--${boundary}--\r\n`)];
    const path = `${this.location(repository)}/releases/${release}/assets`;
    const response = await this.client.upload(`${path}?name=${encodeURIComponent(file.name)}`, {
      content: Buffer.concat(parts),
      type: `multipart/form-data; boundary=${boundary}`,
      signal: file.signal,
    });
    if (response.status !== 201) throw this.client.failure(response);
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
