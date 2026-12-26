import { stat } from 'node:fs/promises';
import path from 'node:path';
import { splitNul } from '../git/run';
import { isMissing } from '../storage/files';
import type { Project } from './project';

export interface PrivateFile {
  path: string;
  size: number;
  /** false: the next send will save it for the first time. */
  saved: boolean;
}

/** The files only the private side receives. Their content is not read. */
export async function listPrivateFiles(project: Project): Promise<PrivateFile[]> {
  const { repo, complete, record } = project;
  const known = new Set([
    ...(await repo.trackedPaths()),
    ...(await repo.changes()).map((change) => change.path),
  ]);
  const tracked = splitNul((await complete.git(['ls-files', '-z'])).stdout);
  const { changes } = await complete.pending(repo, record.exclusions);
  const saved = new Map(tracked.map((file) => [file, true]));
  for (const change of changes) if (change.kind === 'added') saved.set(change.path, false);

  const files: PrivateFile[] = [];
  for (const [file, isSaved] of saved) {
    if (known.has(file)) continue;
    try {
      const { size } = await stat(path.join(repo.root, file));
      files.push({ path: file, size, saved: isSaved });
    } catch (error) {
      if (!isMissing(error)) throw error; // deleted: shown among the changes
    }
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}
