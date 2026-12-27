import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, constants, open, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

const TEMPORARY = '.doublepush-update';

export async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) hash.update(chunk);
  return hash.digest('hex');
}

async function isAppImage(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    const { buffer } = await handle.read(Buffer.alloc(11), 0, 11, 0);
    return (
      buffer.toString('latin1', 0, 4) === '\x7fELF' && buffer.toString('latin1', 8) === 'AI\x02'
    );
  } finally {
    await handle.close();
  }
}

/**
 * Puts a new version in the place of an AppImage, in one step: whenever this stops, the file is
 * either the old version or the new one, and works. The name stays the same, because the hooks of
 * the projects, the menu and the start of the session lead to it.
 */
export async function replaceAppImage(target: string, file: string, digest: string): Promise<void> {
  if (!(await isAppImage(target))) throw new Error('The file to replace is not an AppImage.');
  const { mode } = await stat(target);
  // Next to it: only there can one step be enough. The download may be on another disk.
  const beside = `${target}.${randomBytes(6).toString('hex')}${TEMPORARY}`;
  try {
    await copyFile(file, beside, constants.COPYFILE_EXCL);
    if ((await sha256(beside)) !== digest || !(await isAppImage(beside)))
      throw new Error('The new version is damaged.');
    const handle = await open(beside, 'r+');
    try {
      await handle.chmod((mode & 0o777) | 0o100);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(beside, target);
  } catch (error) {
    await rm(beside, { force: true });
    throw error;
  }
}

/** Removes what an interrupted replacement left next to the AppImage. */
export async function removeUnfinished(target: string): Promise<void> {
  const start = `${path.basename(target)}.`;
  for (const name of await readdir(path.dirname(target)).catch((): string[] => []))
    if (name.startsWith(start) && name.endsWith(TEMPORARY))
      await rm(path.join(path.dirname(target), name), { force: true }).catch(() => undefined);
}
