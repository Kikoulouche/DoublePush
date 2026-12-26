import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { isMissing } from '../storage/files';
import { ALLOWED_NAMES } from './denylist';

export interface SecretValue {
  /** Where it comes from. Shown to the user, unlike the value. */
  key: string;
  file: string;
  value: string;
}

export interface EnvValues {
  values: SecretValue[];
  /** Folders that could not be searched. */
  unreadable: string[];
}

export const MINIMUM_LENGTH = 8;

const BANAL_WORDS = new Set([
  'password',
  'changeme',
  'change-me',
  'change_me',
  'postgres',
  'postgresql',
  'undefined',
  'disabled',
  'localhost',
  'development',
  'production',
  'staging',
  'preproduction',
  'application/json',
  'utf8mb4_unicode_ci',
  'utf8mb4_general_ci',
]);

const BANAL_SHAPES = [
  /^(.)\1*$/su, // one repeated character
  /^\$\{?\w+\}?$/, // a reference to another variable
  /^<[^<>]*>$/, // <your token>
  /^your[-_ ][a-z-_ ]+$/i,
  /^(127\.0\.0\.1|0\.0\.0\.0|localhost|\[::1\])(:\d+)?$/i,
  /^[a-z][a-z0-9+.-]*:\/\/(127\.0\.0\.1|0\.0\.0\.0|localhost|\[::1\])(:\d+)?(\/[^?#@]*)?$/i,
  /^(Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[\w/+-]+$/,
];

export function isBanal(value: string): boolean {
  return (
    value.length < MINIMUM_LENGTH ||
    BANAL_WORDS.has(value.toLowerCase()) ||
    BANAL_SHAPES.some((shape) => shape.test(value))
  );
}

/** Windows PowerShell writes UTF-16 by default. */
function decode(content: Buffer): string {
  if (content[0] === 0xff && content[1] === 0xfe) return content.toString('utf16le', 2);
  if (content[0] === 0xfe && content[1] === 0xff)
    return Buffer.from(content.subarray(2, content.length - (content.length % 2)))
      .swap16()
      .toString('utf16le');
  return content.toString('utf8').replace(/^\uFEFF/, '');
}

const unescape = (text: string): string =>
  text.replace(/\\(.)/gs, (_, character: string) =>
    character === 'n' ? '\n' : character === 'r' ? '\r' : character === 't' ? '\t' : character,
  );

/** Every form a value may take, since .env dialects disagree on quotes and comments. */
function* valueForms(raw: string, rest: string): Generator<string> {
  const quote = raw[0];
  if (quote === '"' || quote === "'" || quote === '`') {
    const closed = new RegExp(`^${quote}((?:\\\\[\\s\\S]|(?!${quote})[^\\\\])*)${quote}`).exec(
      rest,
    );
    if (closed?.[1] !== undefined) {
      yield closed[1];
      if (quote === '"') yield unescape(closed[1]);
      return;
    }
  }
  yield raw;
  yield raw.replace(/\s+#.*$/, '');
  yield raw.replace(/#.*$/, '').trimEnd();
}

/** Parts of a value that are secrets on their own. */
function* expand(value: string): Generator<string> {
  yield value;
  const password = /^[a-z][a-z0-9+.-]*:\/\/[^\s:@/]*:([^\s@]+)@/i.exec(value)?.[1];
  if (password !== undefined) {
    yield password;
    try {
      yield decodeURIComponent(password);
    } catch {
      // Not percent-encoded.
    }
  }
  if (value.includes('\n'))
    for (const line of value.split(/\r?\n/)) if (line.trim().length >= 16) yield line.trim();
}

export function parseEnvValues(content: Buffer, file: string): SecretValue[] {
  const text = decode(content).replace(/\r\n?/g, '\n');
  const found = new Map<string, SecretValue>();
  // Values commented out are often former secrets. Prose is not: hence the upper case.
  const line =
    /^[ \t]*(?:#[ \t]*(?=[A-Z][A-Z0-9_]*=))?(?:export[ \t]+)?([\w.-]+)[ \t]*(?:=|:[ \t])[ \t]*(.*)$/gm;
  for (const match of text.matchAll(line)) {
    const [whole, key = '', raw = ''] = match;
    const rest = text.slice(match.index + whole.length - raw.length);
    for (const form of valueForms(raw.trimEnd(), rest))
      for (const value of expand(form))
        if (!isBanal(value) && !found.has(value)) found.set(value, { key, file, value });
  }
  return [...found.values()];
}

export function isEnvFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (ALLOWED_NAMES.includes(lower)) return false;
  return lower === '.env' || lower.startsWith('.env.') || lower.endsWith('.env');
}

/** Third-party packages ship .env fixtures, and these folders are never sent anywhere. */
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__']);
const MAXIMUM_ENV_SIZE = 5 * 1024 * 1024;

/** Collects the values of all the .env files of a project, whether Git ignores them or not. */
export async function collectEnvValues(root: string): Promise<EnvValues> {
  const values = new Map<string, SecretValue>();
  const unreadable: string[] = [];

  const readEnv = async (relative: string): Promise<void> => {
    const full = path.join(root, relative);
    let content: Buffer;
    try {
      const info = await stat(full); // follows links: the value matters, not where it lives
      if (!info.isFile()) return;
      if (info.size > MAXIMUM_ENV_SIZE)
        throw new DoublePushError('check-failed', `${relative} is too large to be read.`);
      content = await readFile(full);
    } catch (error) {
      if (isMissing(error)) return; // deleted meanwhile, or a dangling link
      if (error instanceof DoublePushError) throw error;
      // Without its values nothing can be guaranteed: the public side must be blocked.
      throw new DoublePushError('check-failed', `${relative} cannot be read.`, { cause: error });
    }
    for (const item of parseEnvValues(content, relative))
      if (!values.has(item.value)) values.set(item.value, item);
  };

  const walk = async (relative: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(path.join(root, relative), { withFileTypes: true });
    } catch (error) {
      if (isMissing(error) && relative !== '') return;
      if (relative === '') throw error;
      unreadable.push(relative);
      return;
    }
    for (const entry of entries) {
      const child = relative === '' ? entry.name : `${relative}/${entry.name}`;
      // A junction on Windows is reported as a link: never followed.
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(entry.name.toLowerCase())) await walk(child);
      } else if (isEnvFile(entry.name)) await readEnv(child);
    }
  };

  if (!(await lstat(root)).isDirectory())
    throw new DoublePushError('check-failed', 'The project folder is not a folder.');
  await walk('');
  return { values: [...values.values()], unreadable };
}
