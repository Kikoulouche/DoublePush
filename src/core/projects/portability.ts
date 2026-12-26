import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { isEnvFile } from '../security/envValues';
import { isMissing, writeInProject } from '../storage/files';
import { exists } from './copy';
import { foldCase, isPossibleOnWindows, sameNames } from './names';

/** What works on this system, and may not on another one. Never blocks a send. */
export interface Trap {
  kind:
    | 'windows-name'
    /** Names that differ by case, or by the encoding of accents only. */
    | 'same-name'
    | 'long-path'
    /** Windows line endings in a .env: a program on Linux would read them as part of the values. */
    | 'env-line-endings';
  files: string[];
}

/** Windows usually stops at 260 characters, the folder of the project included. */
const LONG = 200;
const MAXIMUM_ENV = 1024 * 1024;

async function readText(file: string): Promise<string | undefined> {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > MAXIMUM_ENV) return undefined;
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(file));
  } catch (error) {
    if (isMissing(error) || error instanceof TypeError) return undefined;
    throw error;
  }
}

/** Looks at the files about to be sent, among all those of the project. */
export async function findTraps(
  root: string,
  changed: readonly string[],
  all: Iterable<string>,
): Promise<Trap[]> {
  const fresh = new Set(changed);
  const names = sameNames(new Set([...all, ...changed]), foldCase);
  const isConcerned = (name: string): boolean =>
    fresh.has(name) || changed.some((file) => file.startsWith(`${name}/`));
  const endings: string[] = [];
  for (const file of changed)
    if (isEnvFile(path.posix.basename(file)))
      if ((await readText(path.join(root, file)))?.includes('\r\n')) endings.push(file);
  const traps: Trap[] = [
    { kind: 'windows-name', files: changed.filter((file) => !isPossibleOnWindows(file)) },
    { kind: 'same-name', files: names.filter((group) => group.some(isConcerned)).flat() },
    { kind: 'long-path', files: changed.filter((file) => file.length > LONG) },
    { kind: 'env-line-endings', files: endings },
  ];
  return traps.filter(({ files }) => files.length > 0);
}

/** Only what must be the same everywhere: other files keep the habits of each system. */
const ATTRIBUTES = `# These files need Linux line endings, on every system.
.env* text eol=lf
*.sh text eol=lf
`;

/** Gives Linux line endings to these files, and to the next ones. The user agreed. */
export async function useLinuxLineEndings(root: string, files: readonly string[]): Promise<void> {
  for (const file of files) {
    const full = path.join(root, file);
    const text = await readText(full);
    if (!text?.includes('\r\n')) continue;
    const { mode } = await lstat(full);
    await writeInProject(root, file, text.replaceAll('\r\n', '\n'), mode & 0o777);
  }
  // An existing one belongs to the user.
  if (!(await exists(path.join(root, '.gitattributes'))))
    await writeInProject(root, '.gitattributes', ATTRIBUTES, 0o644);
}
