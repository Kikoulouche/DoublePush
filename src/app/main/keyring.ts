import path from 'node:path';
import { z } from 'zod';
import { MemorySecretStore, type SecretStore } from '../../core/credentials/secretStore';
import { privateDirectory, readJson, writeJson } from '../../core/storage/files';

/** The part of Electron's safeStorage that is used. */
export interface Encryption {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(text: string): Promise<Buffer>;
  decryptStringAsync(data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

/**
 * Whether a text was really encrypted with a key of the system. Without a keyring, Electron on
 * Linux says that encryption is available, then uses a key written in its own source code. Only
 * the first bytes tell: "v11" for a keyring, "v12" for the portal, "v10" for the fixed key.
 */
export const isProtected = (data: Buffer, platform: NodeJS.Platform): boolean =>
  platform !== 'linux' || /^v1[12]$/.test(data.toString('latin1', 0, 3));

const schema = z.strictObject({
  version: z.literal(1),
  tokens: z.record(z.string(), z.base64()),
});

/** Tokens encrypted by the keyring of the system. */
export class KeyringStore implements SecretStore {
  private readonly file: string;
  private readonly encryption: Encryption;
  private readonly platform: NodeJS.Platform;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(configDirectory: string, encryption: Encryption, platform = process.platform) {
    this.file = path.join(configDirectory, 'jetons.json');
    this.encryption = encryption;
    this.platform = platform;
  }

  async get(id: string): Promise<string | undefined> {
    const stored = (await this.read())[id];
    if (stored === undefined) return undefined;
    try {
      const data = Buffer.from(stored, 'base64');
      const { result, shouldReEncrypt } = await this.encryption.decryptStringAsync(data);
      if (shouldReEncrypt) await this.set(id, result);
      return result;
    } catch {
      return undefined; // another keyring: the token must be entered again
    }
  }

  async set(id: string, secret: string): Promise<void> {
    const data = await this.encryption.encryptStringAsync(secret);
    // Checked every time: the keyring may have disappeared since the application started.
    if (!isProtected(data, this.platform)) throw new Error('The keyring is not available.');
    await this.change((tokens) => ({ ...tokens, [id]: data.toString('base64') }));
  }

  async delete(id: string): Promise<void> {
    await this.change((tokens) =>
      Object.fromEntries(Object.entries(tokens).filter(([key]) => key !== id)),
    );
  }

  private async read(): Promise<Record<string, string>> {
    return (await readJson(this.file, schema))?.tokens ?? {};
  }

  private change(
    update: (tokens: Record<string, string>) => Record<string, string>,
  ): Promise<void> {
    const next = this.queue.then(async () => {
      const tokens = update(await this.read());
      await privateDirectory(path.dirname(this.file));
      await writeJson(this.file, { version: 1, tokens });
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}

/** The keyring if it protects anything, the memory otherwise. */
export async function openSecretStore(
  configDirectory: string,
  encryption: Encryption,
  platform = process.platform,
): Promise<{ store: SecretStore; tokens: 'protected' | 'session' }> {
  try {
    if (
      (await encryption.isAsyncEncryptionAvailable()) &&
      isProtected(await encryption.encryptStringAsync('test'), platform)
    )
      return {
        store: new KeyringStore(configDirectory, encryption, platform),
        tokens: 'protected',
      };
  } catch {
    // Not usable: same as absent.
  }
  return { store: new MemorySecretStore(), tokens: 'session' };
}
