import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { insideProject } from '../projects/explain';
import { isEnvFile } from '../security/envValues';
import type { DatabaseConfig } from './config';

/** What a .env file says about the database. The password is named, never given. */
export interface EnvDatabase {
  file: string;
  engine: DatabaseConfig['engine'];
  host: string;
  port: number;
  database: string;
  user: string;
  /** null: the file has none. */
  passwordKey: string | null;
}

const MAXIMUM_SIZE = 5 * 1024 * 1024;
export const DEFAULT_PORT = { mysql: 3306, postgresql: 5432 } as const;

function parse(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const [, key, raw = ''] = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*?)\s*$/.exec(line) ?? [];
    if (key === undefined) continue;
    const [, quote, quoted] = /^(["'`])((?:\\.|(?!\1).)*)\1/.exec(raw) ?? [];
    if (quoted === undefined) values.set(key, raw.replace(/(^|\s+)#.*$/, ''));
    else values.set(key, quote === '"' ? quoted.replace(/\\(["\\$])/g, '$1') : quoted);
  }
  return values;
}

async function readEnv(root: string, file: string): Promise<Map<string, string>> {
  const name = insideProject(root, file);
  if (!isEnvFile(path.posix.basename(name)))
    throw new DoublePushError('invalid-input', 'This is not a .env file.');
  const full = path.join(root, name);
  const info = await lstat(full);
  if (!info.isFile() || info.size > MAXIMUM_SIZE)
    throw new DoublePushError('invalid-file', 'This .env file cannot be read.');
  return parse(await readFile(full, 'utf8'));
}

function fromUrl(
  text: string,
): (Omit<EnvDatabase, 'file' | 'passwordKey'> & { password: string }) | undefined {
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  const engine = /^(mysql|mariadb)(\+\w+)?:$/.test(url.protocol)
    ? 'mysql'
    : /^postgres(ql)?(\+\w+)?:$/.test(url.protocol)
      ? 'postgresql'
      : undefined;
  if (engine === undefined) return undefined;
  try {
    return {
      engine,
      host: url.hostname === '' ? '127.0.0.1' : url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port === '' ? DEFAULT_PORT[engine] : Number(url.port),
      database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    };
  } catch {
    return undefined; // not percent-encoded as it should be
  }
}

/** Laravel, Symfony and the official images each have their own names. */
const FAMILIES = [
  { prefix: 'DB', database: ['DATABASE', 'NAME'], user: ['USERNAME', 'USER'], engine: undefined },
  { prefix: 'MYSQL', database: ['DATABASE'], user: ['USER'], engine: 'mysql' },
  { prefix: 'MARIADB', database: ['DATABASE'], user: ['USER'], engine: 'mysql' },
  { prefix: 'POSTGRES', database: ['DB', 'DATABASE'], user: ['USER'], engine: 'postgresql' },
  { prefix: 'PG', database: ['DATABASE'], user: ['USER'], engine: 'postgresql' },
] as const;

function describe(file: string, values: ReadonlyMap<string, string>): EnvDatabase | undefined {
  for (const [key, value] of values) {
    if (!/(^|_)(DATABASE|DB|MYSQL|MARIADB|POSTGRES|POSTGRESQL)_(URL|URI)$/.test(key)) continue;
    const found = fromUrl(value);
    if (!found) continue;
    const { password, ...rest } = found;
    return { file, ...rest, passwordKey: password === '' ? null : key };
  }
  for (const family of FAMILIES) {
    const joined = (end: string): string =>
      `${family.prefix}${family.prefix === 'PG' ? '' : '_'}${end}`;
    const first = (ends: readonly string[]): string | undefined =>
      ends
        .map((end) => values.get(joined(end)))
        .find((value) => value !== undefined && value !== '');
    const database = first(family.database);
    if (database === undefined) continue;
    const said = `${first(['CONNECTION', 'DRIVER', 'ENGINE', 'TYPE']) ?? ''} ${first(['PORT']) ?? ''}`;
    const engine = family.engine ?? (/postgres|pgsql|5432/i.test(said) ? 'postgresql' : 'mysql');
    if (family.engine === undefined && /sqlite|sqlsrv|mongo|oracle/i.test(said)) continue;
    const port = Number(first(['PORT']));
    const passwordKey = [joined('PASSWORD'), joined('PASS')].find(
      (key) => (values.get(key) ?? '') !== '',
    );
    return {
      file,
      engine,
      host: first(['HOST']) ?? '127.0.0.1',
      port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT[engine],
      database,
      user: first(family.user) ?? (engine === 'postgresql' ? 'postgres' : 'root'),
      passwordKey: passwordKey ?? null,
    };
  }
  return undefined;
}

/** Reads the .env files at the root of the project. Only called once the user agreed. */
export async function findDatabases(root: string): Promise<EnvDatabase[]> {
  const found: EnvDatabase[] = [];
  for (const entry of await readdir(root, { withFileTypes: true }))
    if (entry.isFile() && isEnvFile(entry.name)) {
      const database = describe(entry.name, await readEnv(root, entry.name));
      if (database) found.push(database);
    }
  return found.sort((a, b) => a.file.length - b.file.length);
}

export async function envPassword(root: string, file: string, key: string): Promise<string> {
  const value = (await readEnv(root, file)).get(key);
  if (value === undefined)
    throw new DoublePushError('database-failed', `${key} is no longer in ${file}.`);
  return /_(URL|URI)$/.test(key) ? (fromUrl(value)?.password ?? '') : value;
}
