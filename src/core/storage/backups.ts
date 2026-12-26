import { lstat, readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import { listProjects } from '../projects/record';
import { isMissing } from './files';
import { projectStore } from './projectStore';

/** Names given by `stamp()`: the date, then what it is. Nothing else is ever touched here. */
const NAME = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)-(\d{3})Z-[0-9a-f]{4}-([a-z]+)(?:\.git)?$/;
const KINDS = ['original', 'complete', 'public', 'fichiers', 'base'] as const;

export interface Backup {
  /** The project it belongs to, which may be gone. */
  id: string;
  /** Name of the folder. */
  name: string;
  /**
   * original: the .git found when the project was added.
   * complete, public: a repository of a project that was removed or connected again.
   * fichiers: files that were in the way of a reception, or replaced by an older version.
   * base: a database, before an export was put back into it.
   */
  kind: (typeof KINDS)[number];
  at: string;
  size: number;
  project: string | null;
  /** Needed to put the former .git back when the project is removed. */
  needed: boolean;
}

function parse(name: string): { at: string; kind: Backup['kind'] } | undefined {
  const [, year, month, day, hour, minute, second, thousandth, label] = NAME.exec(name) ?? [];
  const kind = KINDS.find((item) => item === label);
  if (kind === undefined) return undefined;
  const at = `${year ?? ''}-${month ?? ''}-${day ?? ''}T${hour ?? ''}:${minute ?? ''}:${second ?? ''}.${thousandth ?? ''}Z`;
  return Number.isNaN(Date.parse(at)) ? undefined : { at, kind };
}

async function sizeOf(folder: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) total += await sizeOf(full);
    else if (entry.isFile()) total += (await lstat(full)).size;
  }
  return total;
}

const namesIn = async (folder: string): Promise<string[]> => {
  try {
    const entries = await readdir(folder, { withFileTypes: true });
    // A link is never followed: it could lead anywhere.
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
};

export const backupsFolder = (dataDirectory: string): string =>
  path.join(dataDirectory, 'sauvegardes');

/** Most recent first. */
export async function listBackups(dataDirectory: string): Promise<Backup[]> {
  const records = await listProjects(dataDirectory);
  const root = backupsFolder(dataDirectory);
  const found: Backup[] = [];
  for (const id of await namesIn(root)) {
    const record = records.find((item) => item.id === id);
    for (const name of await namesIn(path.join(root, id))) {
      const parsed = parse(name);
      if (!parsed) continue;
      const folder = path.join(root, id, name);
      found.push({
        id,
        name,
        ...parsed,
        size: await sizeOf(folder),
        project: record?.name ?? null,
        needed: record?.undo.backup === folder,
      });
    }
  }
  return found.sort((a, b) => b.at.localeCompare(a.at));
}

/** Deletes one backup for good. To be called only after the user agreed. */
export async function removeBackup(
  dataDirectory: string,
  { id, name }: Pick<Backup, 'id' | 'name'>,
): Promise<void> {
  const found = (await listBackups(dataDirectory)).find(
    (backup) => backup.id === id && backup.name === name,
  );
  if (!found) throw new DoublePushError('invalid-input', 'Unknown backup.');
  if (found.needed)
    throw new DoublePushError('invalid-input', 'This backup is needed to remove the project.');
  const { backups } = projectStore(dataDirectory, id);
  await rm(path.join(backups, name), { recursive: true, force: true });
  await rmdir(backups).catch(() => undefined); // fails unless it is empty
}

/** Applies the retention chosen by the user. What is still needed always stays. */
export async function removeOldBackups(
  dataDirectory: string,
  days: number,
  now = Date.now(),
): Promise<number> {
  const limit = now - days * 86_400_000;
  let removed = 0;
  for (const backup of await listBackups(dataDirectory))
    if (!backup.needed && Date.parse(backup.at) < limit) {
      await removeBackup(dataDirectory, backup);
      removed += 1;
    }
  return removed;
}
