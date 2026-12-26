import { z } from 'zod';
import { DoublePushError } from '../core/errors';
import type { Visibility } from '../core/security/visibility';
import type { Provider, RepositoryRef } from './provider';

const repositorySchema = z.object({ full_name: z.string(), private: z.boolean() });

/** Forgejo, and Gitea, which has the same API. */
export class ForgejoProvider implements Provider {
  readonly kind = 'forgejo';
  private readonly base: string;
  private readonly token: string;

  constructor(options: { url: string; token: string; allowInsecure?: boolean }) {
    const url = new URL(options.url);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && options.allowInsecure))
      throw new DoublePushError('insecure-url', 'HTTPS is required.');
    this.base = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    this.token = options.token;
  }

  async readVisibility({ owner, name }: RepositoryRef): Promise<Visibility> {
    const path = `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    const response = await fetch(this.base + path, {
      headers: { Accept: 'application/json', Authorization: `token ${this.token}` },
      // A renamed repository answers with a redirection: the answer would be about another one.
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return 'unknown';
    const answer = repositorySchema.safeParse(await response.json());
    if (!answer.success) return 'unknown';
    if (answer.data.full_name.toLowerCase() !== `${owner}/${name}`.toLowerCase()) return 'unknown';
    return answer.data.private ? 'private' : 'public';
  }
}
