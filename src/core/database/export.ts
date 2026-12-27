import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { DoublePushError } from '../errors';
import { insideProject } from '../projects/explain';
import type { Project } from '../projects/project';
import { stamp } from '../projects/copy';
import { isMissing, privateDirectory, removeTemporaries, renameWhenFree } from '../storage/files';
import { withLock } from '../storage/lock';
import type { DatabaseConfig } from './config';
import { envPassword } from './env';
import { EXPORT_FOLDER, exportPath, isExport } from './place';
import { runDatabaseTool } from './tools';

/** A table, as each engine writes it. PostgreSQL reads a pattern: quotes make it a plain name. */
function tableOption(engine: DatabaseConfig['engine'], table: string): string {
  if (engine === 'mysql') return table;
  const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
  const dot = table.indexOf('.');
  if (dot === -1) return `--table=${quote(table)}`;
  return `--table=${quote(table.slice(0, dot))}.${quote(table.slice(dot + 1))}`;
}

/** Everything a consistent export needs, and no date: the same data gives the same file. */
function dumpArguments(config: DatabaseConfig): string[] {
  const { engine, database, tables, content } = config;
  const chosen = tables.map((table) => tableOption(engine, table));
  if (engine === 'postgresql')
    return [
      ...['--format=plain', '--encoding=UTF8', '--clean', '--if-exists', '--no-owner'],
      ...['--no-privileges', `--dbname=${database}`],
      ...(content === 'structure' ? ['--schema-only'] : []),
      ...chosen,
    ];
  return [
    ...['--single-transaction', '--quick', '--skip-dump-date', '--hex-blob', '--triggers'],
    ...['--no-tablespaces', '--default-character-set=utf8mb4'],
    // They are known to only one of the two families of programs.
    ...['--loose-set-gtid-purged=OFF', '--loose-column-statistics=0'],
    ...(tables.length === 0 ? ['--routines', '--events'] : []),
    ...(content === 'structure' ? ['--no-data'] : []),
    ...['--', database, ...chosen],
  ];
}

const FINISHED = {
  mysql: /^-- Dump completed/m,
  postgresql: /^-- PostgreSQL database dump complete/m,
} as const;

const HEAD = 16 * 1024;
const TAIL = 4 * 1024;

/**
 * Recent versions of pg_dump wrap the file between "\restrict key" and "\unrestrict key", with a
 * key drawn at random: every export would differ. They are taken out, and put back with a new
 * key when the file is read again.
 */
class Restrictions {
  private head: Buffer | undefined = Buffer.alloc(0);
  private tail = Buffer.alloc(0);
  private key: string | undefined;

  *push(chunk: Buffer): Generator<Buffer> {
    let data = chunk;
    if (this.head) {
      this.head = Buffer.concat([this.head, chunk]);
      if (this.head.length < HEAD) return;
      data = this.withoutFirst(this.head);
      this.head = undefined;
    }
    const all = Buffer.concat([this.tail, data]);
    const ready = Math.max(0, all.length - TAIL);
    this.tail = all.subarray(ready);
    if (ready > 0) yield all.subarray(0, ready);
  }

  /** What was held back. It includes the end of the file. */
  end(): Buffer {
    const all = this.head ? this.withoutFirst(this.head) : this.tail;
    if (this.key === undefined) return all;
    const text = all.toString('latin1');
    return Buffer.from(
      text.replace(new RegExp(`^\\\\unrestrict ${this.key}\\r?\\n`, 'm'), ''),
      'latin1',
    );
  }

  /** Only before the first instruction: further on, it could be a row of a table. */
  private withoutFirst(data: Buffer): Buffer {
    const text = data.toString('latin1');
    const match = /^(?:(?:--[^\n]*)?\r?\n)*(\\restrict ([A-Za-z0-9]+)\r?\n)/.exec(text);
    if (match?.[1] === undefined) return data;
    this.key = match[2];
    const at = match[0].length - match[1].length;
    return Buffer.from(text.slice(0, at) + text.slice(at + match[1].length), 'latin1');
  }
}

export interface DatabaseAccess {
  config: DatabaseConfig;
  /** Only for a password kept by the keyring. */
  stored: string | undefined;
}

async function passwordOf(project: Project, { config, stored }: DatabaseAccess): Promise<string> {
  const { password } = config;
  if (password.from === 'none') return '';
  if (password.from === 'env') return envPassword(project.repo.root, password.file, password.key);
  if (stored === undefined)
    throw new DoublePushError('database-failed', 'The password must be entered again.');
  return stored;
}

/** Writes a dump next to its place, and moves it there only if it is whole. */
async function dumpTo(
  project: Project,
  access: DatabaseAccess,
  target: string,
  signal: AbortSignal | undefined,
): Promise<number> {
  const { config } = access;
  const password = await passwordOf(project, access);
  const temporary = `${target}.${randomBytes(6).toString('hex')}.doublepush-tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  const limit = config.limitMb * 1024 * 1024;
  const filter = config.engine === 'postgresql' ? new Restrictions() : undefined;
  let size = 0;
  let last = Buffer.alloc(0);
  const write = async (chunk: Buffer): Promise<void> => {
    size += chunk.length;
    if (size > limit)
      throw new DoublePushError('database-too-large', `More than ${config.limitMb} MB.`);
    last = Buffer.concat([last, chunk]).subarray(-TAIL);
    await handle.writeFile(chunk);
  };
  try {
    try {
      await runDatabaseTool(config, 'dump', dumpArguments(config), {
        temporary: project.store.directory,
        password,
        signal,
        onOutput: async (chunk) => {
          if (filter) for (const part of filter.push(chunk)) await write(part);
          else await write(chunk);
        },
      });
      if (filter) await write(filter.end());
      if (!FINISHED[config.engine].test(last.toString('latin1')))
        throw new DoublePushError('database-failed', 'The export stopped before its end.');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWhenFree(temporary, target);
    return size;
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Both folders must be real ones: writing through a link would leave the project. */
async function exportFolder(root: string): Promise<string> {
  let folder = root;
  for (const part of EXPORT_FOLDER.split('/')) {
    folder = path.join(folder, part);
    try {
      if (!(await lstat(folder)).isDirectory())
        throw new DoublePushError('file-in-the-way', 'A file or a link is in the way.');
    } catch (error) {
      if (!isMissing(error)) throw error;
      await mkdir(folder, { mode: 0o700 });
    }
  }
  return folder;
}

/** Exports the database in the project. When it fails, the export before it stays as it was. */
export async function exportDatabase(
  project: Project,
  access: DatabaseAccess,
  signal?: AbortSignal,
): Promise<{ path: string; size: number }> {
  return withLock(project.store.lock, async () => {
    const { root } = project.repo;
    await removeTemporaries(await exportFolder(root));
    const file = exportPath(access.config.database);
    return { path: file, size: await dumpTo(project, access, path.join(root, file), signal) };
  });
}

export interface ExportFile {
  path: string;
  size: number;
  at: string;
}

export async function listExports(root: string): Promise<ExportFile[]> {
  const folder = path.join(root, EXPORT_FOLDER);
  const names = await readdir(folder).catch((): string[] => []);
  const files: ExportFile[] = [];
  for (const name of names.sort()) {
    const file = `${EXPORT_FOLDER}/${name}`;
    if (!isExport(file)) continue;
    const info = await lstat(path.join(folder, name));
    if (info.isFile()) files.push({ path: file, size: info.size, at: info.mtime.toISOString() });
  }
  return files;
}

/** The first lines say which kind of server wrote the file. */
async function assertSameEngine(file: string, engine: DatabaseConfig['engine']): Promise<void> {
  const handle = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD), 0, HEAD, 0);
    const text = buffer.toString('latin1', 0, bytesRead);
    const found = /^-- PostgreSQL database dump/m.test(text)
      ? 'postgresql'
      : /^-- (MySQL|MariaDB) dump/m.test(text)
        ? 'mysql'
        : undefined;
    if (found !== engine)
      throw new DoublePushError('invalid-file', 'This export is not for this kind of database.');
  } finally {
    await handle.close();
  }
}

/**
 * Puts an export back into the database of this machine. `confirmed` is the name the user typed.
 * The database is saved first: without that copy, nothing is changed.
 */
export async function restoreDatabase(
  project: Project,
  access: DatabaseAccess,
  wanted: { file: string; confirmed: string },
  signal?: AbortSignal,
): Promise<{ backup: string }> {
  const { config } = access;
  if (wanted.confirmed !== config.database)
    throw new DoublePushError('invalid-input', 'The name of the database does not match.');
  const { root } = project.repo;
  const file = insideProject(root, wanted.file);
  if (!isExport(file)) throw new DoublePushError('invalid-input', 'This is not an export.');
  return withLock(project.store.lock, async () => {
    const full = path.join(await exportFolder(root), path.posix.basename(file));
    if (!(await lstat(full)).isFile())
      throw new DoublePushError('file-in-the-way', 'This is not an ordinary file.');
    await assertSameEngine(full, config.engine);

    const { store } = project;
    const backup = path.join(store.backups, `${stamp()}-base`);
    await privateDirectory(backup);
    try {
      const whole: DatabaseConfig = { ...config, tables: [], content: 'everything', limitMb: 2000 };
      const copy = path.join(backup, path.posix.basename(exportPath(config.database)));
      await dumpTo(project, { ...access, config: whole }, copy, signal);
    } catch (error) {
      await rm(backup, { recursive: true, force: true });
      throw error;
    }

    const password = await passwordOf(project, access);
    const common = { temporary: store.directory, password, signal };
    if (config.engine === 'mysql')
      // In this mode, the client obeys no command of its own hidden in the file.
      await runDatabaseTool(
        config,
        'client',
        ['--binary-mode', '--default-character-set=utf8mb4', '--', config.database],
        { ...common, input: createReadStream(full) },
      );
    else {
      const key = randomBytes(24).toString('hex');
      // Same for this one: "\!" would start a program. All or nothing, in one transaction.
      const args = ['--no-psqlrc', '--quiet', '--single-transaction', '--set=ON_ERROR_STOP=1'];
      await runDatabaseTool(config, 'client', [...args, `--dbname=${config.database}`], {
        ...common,
        input: Readable.from(restricted(full, key)),
      });
    }
    return { backup };
  });
}

async function* restricted(file: string, key: string): AsyncGenerator<Buffer> {
  yield Buffer.from(`\\restrict ${key}\n`);
  for await (const chunk of createReadStream(file)) yield chunk as Buffer;
  yield Buffer.from(`\n\\unrestrict ${key}\n`);
}

/** The tables of the database, to choose from. */
export async function listTables(
  project: Project,
  access: DatabaseAccess,
  signal?: AbortSignal,
): Promise<string[]> {
  const { config } = access;
  const chunks: Buffer[] = [];
  const args =
    config.engine === 'mysql'
      ? ['--batch', '--skip-column-names', '--raw', '--execute=SHOW TABLES', '--', config.database]
      : [
          ...[
            '--no-psqlrc',
            '--quiet',
            '--tuples-only',
            '--no-align',
            `--dbname=${config.database}`,
          ],
          "--command=SELECT schemaname || '.' || tablename FROM pg_catalog.pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1",
        ];
  await runDatabaseTool(config, 'client', args, {
    temporary: project.store.directory,
    password: await passwordOf(project, access),
    onOutput: (chunk) => void chunks.push(chunk),
    signal,
  });
  const text = Buffer.concat(chunks).toString('utf8');
  return text.split(/\r?\n/).filter((line) => line !== '');
}
