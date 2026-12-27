import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
  chmod,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
} from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';
import { DoublePushError } from '../errors';

export const isMissing = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  (error.code === 'ENOENT' || error.code === 'ENOTDIR');

/** True when `child` is `parent`, or is somewhere below it. */
export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * The path without any link, nor any short name of Windows ("RUNNER~1"). What does not exist yet
 * is found from the closest folder that does.
 */
export async function realLocation(file: string): Promise<string> {
  const full = path.resolve(file);
  try {
    return await realpath(full);
  } catch (error) {
    const parent = path.dirname(full);
    if (!isMissing(error) || parent === full) throw error;
    return path.join(await realLocation(parent), path.basename(full));
  }
}

/** Creates a folder only the current user can open. Windows relies on the profile's own rights. */
export async function privateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
}

/**
 * Windows refuses to replace or move a file that an antivirus, a backup or an editor is reading.
 * This only lasts an instant.
 */
export async function renameWhenFree(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1)
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : '';
      const isHeld = process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(code);
      if (!isHeld || attempt === 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
}

const TEMPORARY = '.doublepush-tmp';

/**
 * Replaces a file in one step: after a crash, either the old or the new content is there.
 * The temporary file may remain, so it goes to `aside` when the folder belongs to the user.
 */
export async function writeAtomic(
  file: string,
  content: string | Buffer,
  mode = 0o600,
  aside = path.dirname(file),
): Promise<void> {
  const name = `${path.basename(file)}.${randomBytes(6).toString('hex')}${TEMPORARY}`;
  const temporary = path.join(aside, name);
  try {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;
    const handle = await open(temporary, flags, mode);
    try {
      await handle.writeFile(content);
      await handle.chmod(mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWhenFree(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Removes what an interrupted `writeAtomic` left in a folder. */
export async function removeTemporaries(folder: string): Promise<void> {
  const names = await readdir(folder).catch((): string[] => []);
  for (const name of names)
    if (name.endsWith(TEMPORARY)) await rm(path.join(folder, name), { force: true });
}

/** Writes a file of the user's project, leaving nothing else there, even for a moment in Git. */
export async function writeInProject(
  root: string,
  name: string,
  content: string | Buffer,
  mode: number,
): Promise<void> {
  // This folder is forbidden on the public side.
  const aside = path.join(root, '.doublepush');
  await privateDirectory(aside);
  try {
    await writeAtomic(path.join(root, name), content, mode, aside);
  } finally {
    await removeTemporaries(aside);
    if ((await readdir(aside)).length === 0) await rmdir(aside);
  }
}

export async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** Reads and validates a JSON file. Damaged content is an error, never a silent default. */
export async function readJson<T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> {
  const text = await readIfPresent(file);
  if (text === undefined) return undefined;
  try {
    return schema.parse(JSON.parse(text));
  } catch (error) {
    throw new DoublePushError('corrupt-store', `Invalid file: ${path.basename(file)}`, {
      cause: error,
    });
  }
}

export const writeJson = (file: string, value: unknown): Promise<void> =>
  writeAtomic(file, JSON.stringify(value, null, 2) + '\n');
