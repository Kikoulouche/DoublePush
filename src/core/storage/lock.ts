import { randomUUID } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { DoublePushError } from '../errors';
import { isMissing, privateDirectory } from './files';

const lockSchema = z.object({
  pid: z.number().int().positive(),
  token: z.string(),
  at: z.number(),
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

/** A lock left by a crash, or by a session that ended with a reboot. */
function isStale(text: string): boolean {
  try {
    const lock = lockSchema.parse(JSON.parse(text));
    const bootedAt = Date.now() - os.uptime() * 1000;
    return !isAlive(lock.pid) || lock.at < bootedAt - 5000;
  } catch {
    return false; // Being written, or damaged: never steal it.
  }
}

async function tryAcquire(file: string, content: string): Promise<boolean> {
  try {
    const handle = await open(file, 'wx', 0o600);
    try {
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return false;
    throw error;
  }
}

/** Moves a stale lock away. Renaming is atomic, so only one process can succeed. */
async function discardStale(file: string): Promise<boolean> {
  try {
    const seen = await readFile(file, 'utf8');
    if (!isStale(seen)) return false;
    const aside = `${file}.${randomUUID()}`;
    await rename(file, aside);
    const moved = await readFile(aside, 'utf8');
    if (moved !== seen) {
      // Another process replaced it in between: give it back.
      await rename(aside, file);
      return false;
    }
    await rm(aside, { force: true });
    return true;
  } catch (error) {
    if (isMissing(error)) return true;
    throw error;
  }
}

/** Runs one operation at a time on a project, across every DoublePush process. */
export async function withLock<T>(file: string, operation: () => Promise<T>): Promise<T> {
  await privateDirectory(path.dirname(file));
  const content = JSON.stringify({ pid: process.pid, token: randomUUID(), at: Date.now() });
  const acquired =
    (await tryAcquire(file, content)) ||
    ((await discardStale(file)) && (await tryAcquire(file, content)));
  if (!acquired)
    throw new DoublePushError('locked', 'Another operation is already running on this project.');
  try {
    return await operation();
  } finally {
    if ((await readFile(file, 'utf8').catch(() => '')) === content) await rm(file, { force: true });
  }
}
