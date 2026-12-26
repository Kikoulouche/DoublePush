/** Where tokens are kept. The application provides one backed by the keyring of the system. */
export interface SecretStore {
  get(id: string): Promise<string | undefined>;
  set(id: string, secret: string): Promise<void>;
  delete(id: string): Promise<void>;
}

/** Forgets everything when the application closes. Used when the system has no keyring. */
export class MemorySecretStore implements SecretStore {
  private readonly secrets = new Map<string, string>();

  get(id: string): Promise<string | undefined> {
    return Promise.resolve(this.secrets.get(id));
  }

  set(id: string, secret: string): Promise<void> {
    this.secrets.set(id, secret);
    return Promise.resolve();
  }

  delete(id: string): Promise<void> {
    this.secrets.delete(id);
    return Promise.resolve();
  }
}
