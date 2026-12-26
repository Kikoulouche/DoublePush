import type { Visibility } from '../core/security/visibility';

export interface RepositoryRef {
  owner: string;
  name: string;
}

/** What DoublePush expects from a Git hosting service. Grows with the next phases. */
export interface Provider {
  readonly kind: string;
  readVisibility(repository: RepositoryRef): Promise<Visibility>;
}
