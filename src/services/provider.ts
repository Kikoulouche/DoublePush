import { z } from 'zod';
import type { Visibility } from '../core/security/visibility';

export interface RepositoryRef {
  owner: string;
  name: string;
}

export interface Repository extends RepositoryRef {
  visibility: Visibility;
  /** Address for HTTPS. */
  url: string;
  sshUrl: string;
  empty: boolean;
  canPush: boolean;
  archived: boolean;
}

export interface ConnectionTest {
  /** The account the token belongs to. */
  login: string;
  /** Rights the token is known to lack. Empty when the service does not tell. */
  missing: string[];
}

export interface CreateRepository {
  name: string;
  description?: string;
  /** Always stated: nothing becomes public by omission. */
  private: boolean;
}

/** A version as the service shows it. A draft is only seen by those who can write. */
export interface Release {
  id: number;
  tag: string;
  name: string;
  notes: string;
  draft: boolean;
  /** Its page. */
  url: string;
  assets: { name: string; size: number }[];
}

export interface NewRelease {
  tag: string;
  name: string;
  notes: string;
  prerelease: boolean;
}

/** What DoublePush expects from a Git hosting service. */
export interface Provider {
  readonly kind: 'forgejo' | 'github';
  /** The user name that goes with the token, for Git over HTTPS. */
  gitUsername(login: string): string;
  test(): Promise<ConnectionTest>;
  list(): Promise<Repository[]>;
  get(repository: RepositoryRef): Promise<Repository>;
  create(options: CreateRepository): Promise<Repository>;
  readVisibility(repository: RepositoryRef): Promise<Visibility>;
  /** The most recent ones, drafts included. */
  releases(repository: RepositoryRef): Promise<Release[]>;
  /** Always as a draft: nobody else sees it yet. The tag must exist. */
  draftRelease(repository: RepositoryRef, release: NewRelease): Promise<Release>;
  attach(
    repository: RepositoryRef,
    release: number,
    file: { name: string; content: Buffer; signal?: AbortSignal | undefined },
  ): Promise<void>;
  /** Makes a draft visible, with these notes. */
  publishRelease(
    repository: RepositoryRef,
    release: number,
    text: Pick<NewRelease, 'name' | 'notes'>,
  ): Promise<Release>;
}

/** Forgejo, Gitea and GitHub describe a repository in the same way, apart from `empty`. */
export const repositorySchema = z.object({
  name: z.string().min(1),
  owner: z.object({ login: z.string().min(1) }),
  private: z.boolean(),
  clone_url: z.string(),
  ssh_url: z.string(),
  size: z.number().optional(),
  empty: z.boolean().optional(),
  archived: z.boolean().optional(),
  permissions: z.object({ push: z.boolean() }).optional(),
});

export function toRepository(answer: z.infer<typeof repositorySchema>): Repository {
  return {
    owner: answer.owner.login,
    name: answer.name,
    visibility: answer.private ? 'private' : 'public',
    url: answer.clone_url,
    sshUrl: answer.ssh_url,
    empty: answer.empty ?? answer.size === 0,
    canPush: answer.permissions?.push ?? false,
    archived: answer.archived ?? false,
  };
}

export const releaseSchema = z.object({
  id: z.int(),
  tag_name: z.string(),
  name: z.string().nullable(),
  body: z.string().nullish(),
  draft: z.boolean(),
  html_url: z.string(),
  assets: z.array(z.object({ name: z.string(), size: z.number() })).nullish(),
});

export const toRelease = (answer: z.infer<typeof releaseSchema>): Release => ({
  id: answer.id,
  tag: answer.tag_name,
  name: answer.name ?? '',
  notes: answer.body ?? '',
  draft: answer.draft,
  url: answer.html_url,
  assets: (answer.assets ?? []).map(({ name, size }) => ({ name, size })),
});

/** Names every service accepts. */
export const isRepositoryName = (name: string): boolean =>
  /^[\w.-]{1,100}$/.test(name) && !/^\.+$/.test(name) && !/\.(git|wiki|rss|atom)$/i.test(name);

/** The last two parts of an address: owner and name. */
export function repositoryOf(url: string): RepositoryRef | undefined {
  const location = URL.canParse(url) && url.includes('://') ? new URL(url).pathname : url;
  const match = /([^/:\\]+)\/([^/\\]+?)(?:\.git)?\/*$/.exec(location);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  try {
    return { owner: decodeURIComponent(match[1]), name: decodeURIComponent(match[2]) };
  } catch {
    return undefined;
  }
}
