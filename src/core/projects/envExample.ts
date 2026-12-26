import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { isEnvFile } from '../security/envValues';
import { isMissing, readIfPresent, writeInProject } from '../storage/files';

/** The .env.example a folder of the project could have. Not one value is in it. */
export interface EnvExample {
  /** The file to create or to complete, such as "server/.env.example". */
  path: string;
  /** Where the keys come from. */
  sources: string[];
  /** Keys it does not have yet. */
  added: string[];
  exists: boolean;
  /** The whole file, once completed. */
  content: string;
}

const MAXIMUM_SIZE = 5 * 1024 * 1024;
const KEY = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][\w.-]*)[ \t]*(?:=|:[ \t])[ \t]*(.*)$/;

/**
 * A line of a key or of a certificate, left without its quotes, also ends with "=". It would
 * become a name, and be published: when in doubt, it is left out.
 */
const looksLikeName = (key: string): boolean =>
  key.length <= 64 &&
  !(key.length >= 16 && /[a-z]/.test(key) && /[A-Z]/.test(key) && !/[_.-]/.test(key)) &&
  !(key.length >= 32 && !/[_.-]/.test(key));

/** The names of the keys, in order. Values, comments, and what looks like either are dropped. */
export function envKeys(text: string): string[] {
  const keys = new Set<string>();
  let quote = '';
  for (const line of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    if (quote !== '') {
      // Still inside of a value that takes several lines.
      if (closes(line, quote)) quote = '';
      continue;
    }
    if (/^\s*-----BEGIN /.test(line)) quote = '-----END ';
    const [, key = '', value = ''] = KEY.exec(line) ?? [];
    if (key === '') continue;
    if (looksLikeName(key)) keys.add(key);
    const first = value[0] ?? '';
    if (/^["'`]/.test(first) && !closes(value.slice(1), first)) quote = first;
    else if (value.includes('-----BEGIN ') && !value.includes('-----END ')) quote = '-----END ';
  }
  return [...keys];
}

function closes(text: string, quote: string): boolean {
  return quote.length > 1 ? text.includes(quote) : text.replace(/\\./g, '').includes(quote);
}

const SKIPPED = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.doublepush']);

async function envFolders(root: string): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  const walk = async (folder: string): Promise<void> => {
    const entries = await readdir(path.join(root, folder), { withFileTypes: true }).catch(
      (error: unknown) => {
        if (folder === '') throw error;
        return [];
      },
    );
    for (const entry of entries) {
      const child = folder === '' ? entry.name : `${folder}/${entry.name}`;
      // Links are never followed.
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name.toLowerCase())) await walk(child);
      } else if (entry.isFile() && isEnvFile(entry.name))
        found.set(folder, [...(found.get(folder) ?? []), child]);
    }
  };
  await walk('');
  return found;
}

/** What each folder that holds a .env could publish. Writes nothing. */
export async function proposeEnvExamples(root: string): Promise<EnvExample[]> {
  const proposals: EnvExample[] = [];
  for (const [folder, sources] of await envFolders(root)) {
    const keys = new Set<string>();
    for (const source of sources.sort()) {
      const file = path.join(root, source);
      if ((await lstat(file)).size > MAXIMUM_SIZE) continue;
      for (const key of envKeys(await readFile(file, 'utf8'))) keys.add(key);
    }
    const target = folder === '' ? '.env.example' : `${folder}/.env.example`;
    const current = await readCurrent(path.join(root, target));
    const known = new Set(current === undefined ? [] : envKeys(current));
    const added = [...keys].filter((key) => !known.has(key));
    if (added.length === 0 && current === undefined) continue;
    const newLine = current?.includes('\r\n') ? '\r\n' : '\n';
    const start = current === undefined || current === '' ? '' : `${current.trimEnd()}${newLine}`;
    const content =
      added.length === 0
        ? (current ?? '')
        : start + added.map((key) => `${key}=${newLine}`).join('');
    proposals.push({ path: target, sources, added, exists: current !== undefined, content });
  }
  return proposals.sort((a, b) => (a.path < b.path ? -1 : 1));
}

async function readCurrent(file: string): Promise<string | undefined> {
  try {
    if (!(await lstat(file)).isFile())
      throw new DoublePushError('file-in-the-way', 'This is not an ordinary file.');
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  return readIfPresent(file);
}

/** Writes one of the proposals, exactly as it was shown. */
export async function writeEnvExample(
  root: string,
  wanted: Pick<EnvExample, 'path' | 'content'>,
): Promise<void> {
  const proposal = (await proposeEnvExamples(root)).find((item) => item.path === wanted.path);
  if (proposal?.content !== wanted.content)
    throw new DoublePushError('project-changed', 'The .env files changed.');
  await writeInProject(root, proposal.path, proposal.content, 0o644);
}
