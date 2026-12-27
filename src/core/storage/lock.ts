import { randomUUID } from 'node:crypto';
import { open, readFile, rm, stat } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { DoublePushError } from '../errors';
import { isMissing, privateDirectory, renameWhenFree } from './files';

const PIPES = '\\\\.\\pipe\\doublepush-lock-';

const lockSchema = z.object({
  pid: z.number().int().positive(),
  token: z.string(),
  at: z.number(),
  /** Windows only. */
  pipe: z.string().startsWith(PIPES).optional(),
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

/**
 * Windows soon gives the number of a finished process to another one. A pipe, on the other hand,
 * goes away with the process that opened it.
 */
let ownPipe: Promise<string> | undefined;
const openPipe = (): Promise<string> =>
  (ownPipe ??= new Promise((resolve, reject) => {
    const pipe = `${PIPES}${randomUUID()}`;
    const server = createServer((socket) => socket.on('error', () => undefined).destroy());
    server.once('error', (error) => {
      ownPipe = undefined;
      reject(error);
    });
    server.listen(pipe, () => {
      resolve(pipe);
    });
    server.unref();
  }));

const isOpen = (pipe: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect(pipe);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', (error) => {
      resolve(!isMissing(error));
    });
  });

/** A lock left by a crash, or by a session that ended with a reboot. */
async function isStale(text: string, file: string): Promise<boolean> {
  try {
    const lock = lockSchema.parse(JSON.parse(text));
    const bootedAt = Date.now() - os.uptime() * 1000;
    if (!isAlive(lock.pid) || lock.at < bootedAt - 5000) return true;
    return process.platform === 'win32' && lock.pipe !== undefined && !(await isOpen(lock.pipe));
  } catch {
    // Being written, which takes an instant, or cut short by a crash.
    return Date.now() - (await stat(file)).mtimeMs > 60_000;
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
    if (!(await isStale(seen, file))) return false;
    const aside = `${file}.${randomUUID()}`;
    await renameWhenFree(file, aside);
    const moved = await readFile(aside, 'utf8');
    if (moved !== seen) {
      // Another process replaced it in between: give it back.
      await renameWhenFree(aside, file);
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
  const content = JSON.stringify({
    pid: process.pid,
    token: randomUUID(),
    at: Date.now(),
    ...(process.platform === 'win32' ? { pipe: await openPipe() } : {}),
  });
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
