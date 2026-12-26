import { z } from 'zod';
import { DoublePushError } from '../core/errors';
import type { Visibility } from '../core/security/visibility';
import type { JsonClient } from './http';
import {
  isRepositoryName,
  releaseSchema,
  repositorySchema,
  toRelease,
  toRepository,
  type ConnectionTest,
  type CreateRepository,
  type NewRelease,
  type Provider,
  type Release,
  type Repository,
  type RepositoryRef,
} from './provider';

const MAXIMUM_PAGES = 50;

/** What the REST API of Forgejo and the one of GitHub have in common. */
export abstract class RestProvider implements Provider {
  abstract readonly kind: Provider['kind'];
  protected readonly client: JsonClient;

  constructor(client: JsonClient) {
    this.client = client;
  }

  abstract gitUsername(login: string): string;
  abstract test(): Promise<ConnectionTest>;
  protected abstract page(number: number): string;

  protected read<T>(schema: z.ZodType<T>, body: unknown): T {
    const answer = schema.safeParse(body);
    if (!answer.success) throw new DoublePushError('server-error', 'Unexpected answer.');
    return answer.data;
  }

  protected location({ owner, name }: RepositoryRef): string {
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  }

  async list(): Promise<Repository[]> {
    const found: Repository[] = [];
    for (let number = 1; number <= MAXIMUM_PAGES; number += 1) {
      const response = await this.client.request('GET', this.page(number));
      if (response.status !== 200) throw this.client.failure(response);
      const page = this.read(z.array(repositorySchema), response.body);
      if (page.length === 0) break;
      found.push(...page.map(toRepository));
    }
    return found;
  }

  async get(repository: RepositoryRef): Promise<Repository> {
    const response = await this.client.request('GET', this.location(repository));
    if (response.status >= 300 && response.status < 400)
      throw new DoublePushError('repository-missing', 'The repository was moved or renamed.');
    if (response.status !== 200) throw this.client.failure(response);
    const found = toRepository(this.read(repositorySchema, response.body));
    const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
    if (!same(found.owner, repository.owner) || !same(found.name, repository.name))
      throw new DoublePushError('server-error', 'The answer is about another repository.');
    return found;
  }

  async create(options: CreateRepository): Promise<Repository> {
    if (!isRepositoryName(options.name))
      throw new DoublePushError('invalid-input', 'This repository name is not allowed.');
    const response = await this.client.request('POST', '/user/repos', {
      name: options.name,
      description: options.description ?? '',
      private: options.private,
      auto_init: false,
    });
    // GitHub answers 422 to a name already in use.
    if (response.status === 422 && /already exists/.test(JSON.stringify(response.body)))
      throw new DoublePushError('name-taken', 'A repository with this name already exists.');
    if (response.status !== 201) throw this.client.failure(response);
    const created = toRepository(this.read(repositorySchema, response.body));
    if (created.visibility !== (options.private ? 'private' : 'public'))
      throw new DoublePushError('server-error', 'The visibility is not the requested one.');
    return created;
  }

  async releases(repository: RepositoryRef): Promise<Release[]> {
    const path = `${this.location(repository)}/releases?per_page=50&limit=50`;
    const response = await this.client.request('GET', path);
    if (response.status !== 200) throw this.client.failure(response);
    return this.read(z.array(releaseSchema), response.body).map(toRelease);
  }

  async draftRelease(repository: RepositoryRef, release: NewRelease): Promise<Release> {
    const response = await this.client.request('POST', `${this.location(repository)}/releases`, {
      tag_name: release.tag,
      name: release.name,
      body: release.notes,
      draft: true,
      prerelease: release.prerelease,
    });
    if (response.status === 409)
      throw new DoublePushError('release-exists', 'This version already has a page.');
    if (response.status !== 201) throw this.client.failure(response);
    const created = toRelease(this.read(releaseSchema, response.body));
    if (!created.draft)
      throw new DoublePushError('server-error', 'The server did not make it a draft.');
    return created;
  }

  abstract attach(
    repository: RepositoryRef,
    release: number,
    file: { name: string; content: Buffer; signal?: AbortSignal | undefined },
  ): Promise<void>;

  async publishRelease(
    repository: RepositoryRef,
    release: number,
    { name, notes }: Pick<NewRelease, 'name' | 'notes'>,
  ): Promise<Release> {
    const path = `${this.location(repository)}/releases/${release}`;
    const response = await this.client.request('PATCH', path, { name, body: notes, draft: false });
    if (response.status !== 200) throw this.client.failure(response);
    return toRelease(this.read(releaseSchema, response.body));
  }

  async readVisibility(repository: RepositoryRef): Promise<Visibility> {
    return (await this.get(repository)).visibility;
  }
}
