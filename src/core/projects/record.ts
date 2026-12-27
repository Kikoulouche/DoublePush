import { LANGUAGE_CODES } from '../../i18n/languages';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { isMissing, readJson } from '../storage/files';
import { projectStore, type ProjectStore } from '../storage/projectStore';
import { branchSchema, projectNameSchema } from './projectFile';

/** What was changed in the folder, so that it can be put back. */
const undoSchema = z.strictObject({
  /** The original .git was replaced, and this verified copy of it kept. */
  backup: z.string().nullable(),
  /** The .git of the folder is ours: there was none, or it was replaced. */
  replacedGit: z.boolean(),
  /** SHA-256 of the .gitignore we wrote. */
  gitignore: z.string().nullable(),
  projectFile: z.strictObject({ before: z.string().nullable(), after: z.string() }),
  addedRemote: z.string().nullable(),
  /** Settings removed from .git: [name, value]. */
  settings: z.array(z.tuple([z.string(), z.string()])),
});

export const projectRecordSchema = z.strictObject({
  version: z.literal(1),
  id: z.string(),
  name: projectNameSchema,
  root: z.string().min(1),
  addedAt: z.string(),
  situation: z.enum(['clean', 'mixed', 'empty']),
  language: z.enum(LANGUAGE_CODES),
  privateUrl: z.string().min(1),
  /** Identifiers of the accounts to use. null: the user's own Git settings. */
  accounts: z.strictObject({ private: z.string().nullable(), public: z.string().nullable() }),
  /** For a server whose visibility cannot be asked: the user stated that it is private. */
  privateConfirmed: z.boolean(),
  /** The user agreed to plain HTTP or to a folder, for a local server or a VPN. */
  allowInsecure: z.boolean(),
  /** null: private side only. */
  publicRemote: z.string().nullable(),
  branch: branchSchema,
  exclusions: z.array(z.string()),
  /** Names this project adds to the forbidden list. */
  forbidden: z.array(z.string()).default([]),
  /** Set while the online history holds secrets the user has not dealt with. */
  hold: z.enum(['history-exposed']).nullable(),
  undo: undoSchema,
});

export type ProjectRecord = z.infer<typeof projectRecordSchema>;

export const journalSchema = z.strictObject({
  version: z.literal(1),
  /** preparing: the folder is untouched. applying: it may be half changed. */
  phase: z.enum(['preparing', 'applying']),
  record: projectRecordSchema,
});

export type Journal = z.infer<typeof journalSchema>;

/** The projects DoublePush knows, or was adding when it stopped. */
export async function listStores(dataDirectory: string): Promise<ProjectStore[]> {
  try {
    const entries = await readdir(path.join(dataDirectory, 'projets'), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => projectStore(dataDirectory, entry.name));
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

export async function listProjects(dataDirectory: string): Promise<ProjectRecord[]> {
  const records: ProjectRecord[] = [];
  for (const store of await listStores(dataDirectory)) {
    const record = await readJson(store.record, projectRecordSchema);
    if (record) records.push(record);
  }
  return records;
}
