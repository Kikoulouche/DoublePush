import { readdir, readFile, stat } from 'node:fs/promises';

const OLD = 10 * 60 * 1000;

/** Whether a Git command is working on this repository. undefined when it cannot be known. */
async function isGitWorkingOn(gitDir: string): Promise<boolean | undefined> {
  if (process.platform !== 'linux') return undefined;
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
    const [program = ''] = command.split('\0');
    if (/(^|\/)git(-[\w-]+)?$/.test(program) && command.includes(gitDir)) return true;
  }
  return false;
}

/**
 * Whether a lock file was left by a crash. A Git command may outlive the program that started
 * it: where processes cannot be listed, only an old lock is considered abandoned.
 */
export async function isAbandoned(lock: string, gitDir: string): Promise<boolean> {
  const age = await stat(lock).then(
    (info) => Date.now() - info.mtimeMs,
    () => undefined,
  );
  if (age === undefined) return false;
  const working = await isGitWorkingOn(gitDir);
  return working === undefined ? age > OLD : !working;
}
