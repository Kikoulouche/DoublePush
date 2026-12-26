import { createHash, randomBytes } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { cp, lstat, mkdir, readdir, readlink, rename, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { DoublePushError } from '../errors';
import { isMissing } from '../storage/files';

const isRegular = (info: {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}) => info.isFile() || info.isDirectory() || info.isSymbolicLink();

async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/** Every entry of a folder with what identifies its content. Sockets are left out. */
export async function listContent(root: string): Promise<Map<string, string>> {
  const content = new Map<string, string>();
  const walk = async (relative: string): Promise<void> => {
    for (const name of (await readdir(path.join(root, relative))).sort()) {
      const child = path.join(relative, name);
      const full = path.join(root, child);
      const info = await lstat(full);
      if (info.isDirectory()) {
        content.set(child, 'folder');
        await walk(child);
      } else if (info.isSymbolicLink()) content.set(child, `link ${await readlink(full)}`);
      else if (info.isFile()) content.set(child, `file ${await hashFile(full)}`);
    }
  };
  await walk('');
  return content;
}

async function sizeOf(root: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true }))
    if (entry.isFile()) total += (await lstat(path.join(entry.parentPath, entry.name))).size;
  return total;
}

/** Refuses to start what could fill the disk half way. */
export async function assertFreeSpace(
  folder: string,
  source: string,
  copies: number,
): Promise<void> {
  const { bavail, bsize } = await statfs(folder);
  if (bavail * bsize < (await sizeOf(source)) * copies + 50 * 1024 * 1024)
    throw new DoublePushError('disk-full', 'There is not enough free space for the backup.');
}

/** Copies a folder, then reads both sides again: an unverified copy is not a backup. */
export async function copyVerified(from: string, to: string): Promise<void> {
  await mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
  await cp(from, to, {
    recursive: true,
    errorOnExist: true,
    force: false,
    preserveTimestamps: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    filter: async (source) => isRegular(await lstat(source)),
  });
  const [source, copy] = await Promise.all([listContent(from), listContent(to)]);
  const same =
    source.size === copy.size && [...source].every(([name, value]) => copy.get(name) === value);
  if (!same) throw new DoublePushError('copy-failed', 'The copy differs from the original.');
}

/** An editor or an antivirus may hold a folder for a moment, mostly on Windows. */
export async function renamePatiently(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1)
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : '';
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw error;
      if (attempt === 5)
        throw new DoublePushError('folder-busy', 'Another program is using the .git folder.', {
          cause: error,
        });
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
    }
}

export const removeFolder = (folder: string): Promise<void> =>
  rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

export async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/** Sorts by date, and never repeats itself. */
export const stamp = (): string =>
  `${new Date().toISOString().replace(/[-:]/g, '').replace('.', '-')}-${randomBytes(2).toString('hex')}`;
