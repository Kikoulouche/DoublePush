import { access, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DatabaseConfig } from '../../src/core/database/config';
import { exportDatabase, listTables, restoreDatabase } from '../../src/core/database/export';
import { exportPath } from '../../src/core/database/place';
import { runDatabaseTool } from '../../src/core/database/tools';
import type { Project } from '../../src/core/projects/project';
import { createSandbox } from '../helpers/sandbox';

/** Started by scripts/test-databases.mjs, against real servers in temporary containers. */
interface Server {
  title: string;
  engine: DatabaseConfig['engine'];
  place: DatabaseConfig['place'];
}
const servers = JSON.parse(process.env['TEST_DATABASES'] ?? '[]') as Server[];
const password = process.env['TEST_DATABASE_PASSWORD'] ?? '';
const kept = (project: Project): Promise<string[]> =>
  readdir(project.store.backups).catch(() => []);

/** What any user of the machine can read about the programs at work. */
async function commandLines(): Promise<string[]> {
  const lines = await Promise.all(
    (await readdir('/proc'))
      .filter((name) => /^\d+$/.test(name))
      .map((pid) => readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')),
  );
  return lines.map((line) => line.replaceAll('\0', ' '));
}

async function watched<T>(work: Promise<T>): Promise<{ result: T; seen: string[] }> {
  const seen = new Set<string>();
  let over = false as boolean;
  const done = work.finally(() => {
    over = true;
  });
  while (!over) {
    for (const line of await commandLines()) seen.add(line);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return { result: await done, seen: [...seen] };
}

describe.each(servers)('$title', ({ engine, place }) => {
  const create = async (database: string) => {
    const sandbox = await createSandbox();
    const project = { ...sandbox } as unknown as Project;
    const config: DatabaseConfig = {
      engine,
      place,
      database,
      user: engine === 'mysql' ? 'tester' : 'postgres',
      password: { from: 'stored' },
      tables: [],
      content: 'everything',
      limitMb: 50,
    };
    const access = { config, stored: password };
    const sql = async (text: string, target = database): Promise<string> => {
      const chunks: Buffer[] = [];
      const args =
        engine === 'mysql'
          ? [
              '--batch',
              '--skip-column-names',
              '--default-character-set=utf8mb4',
              `--execute=${text}`,
            ]
          : ['--no-psqlrc', '--quiet', '-At', '--set=ON_ERROR_STOP=1', `--command=${text}`];
      const base = engine === 'mysql' ? 'mysql' : 'postgres';
      const to = target === '' ? base : target;
      await runDatabaseTool(
        config,
        'client',
        [...args, ...(engine === 'mysql' ? ['--', to] : [`--dbname=${to}`])],
        {
          temporary: sandbox.store.directory,
          password,
          onOutput: (chunk) => void chunks.push(chunk),
        },
      );
      return Buffer.concat(chunks).toString('utf8').trim();
    };
    await sql(`DROP DATABASE IF EXISTS ${database}`, '');
    await sql(`CREATE DATABASE ${database}`, '');
    await sql('CREATE TABLE clients (id INT PRIMARY KEY, name VARCHAR(200))');
    await sql('CREATE TABLE orders (id INT PRIMARY KEY, client INT REFERENCES clients(id))');
    await sql("INSERT INTO clients VALUES (1, 'Zoé \\\\ l''été'), (2, 'Ann')");
    await sql('INSERT INTO orders VALUES (10, 1)');
    const file = path.join(sandbox.project, exportPath(database));
    return { sandbox, project, config, access, sql, file };
  };

  it('is exported the same way twice, with its password nowhere to be seen', async () => {
    const { sandbox, project, access, file } = await create('shop_export');
    const { result, seen } = await watched(exportDatabase(project, access));
    const first = await readFile(file, 'utf8');
    expect(result).toEqual({
      path: '.doublepush/base/shop_export.sql',
      size: Buffer.byteLength(first),
    });
    expect(first).toContain('Zoé');
    expect(first).not.toMatch(/restrict [A-Za-z0-9]{10}/);
    // The programs were really seen at work.
    expect(seen.some((line) => /(mariadb-|mysql|pg_)dump/.test(line))).toBe(true);
    for (const line of seen) expect(line).not.toContain(password);
    await exportDatabase(project, access);
    expect(await readFile(file, 'utf8')).toBe(first);
    expect(await readdir(path.dirname(file))).toEqual(['shop_export.sql']);
    expect((await readdir(sandbox.store.directory)).filter((n) => n.startsWith('base-'))).toEqual(
      [],
    );
    expect((await listTables(project, access)).map((name) => name.replace('public.', ''))).toEqual([
      'clients',
      'orders',
    ]);
  });

  it('can be limited to some tables, or to their structure', async () => {
    const { project, access, config, file } = await create('shop_part');
    const tables = [engine === 'mysql' ? 'clients' : 'public.clients'];
    await exportDatabase(project, { ...access, config: { ...config, tables } });
    const some = await readFile(file, 'utf8');
    expect(some).toContain('Zoé');
    expect(some).not.toContain('orders');
    await exportDatabase(project, { ...access, config: { ...config, content: 'structure' } });
    const structure = await readFile(file, 'utf8');
    expect(structure).toContain('orders');
    expect(structure).not.toContain('Zoé');
  });

  it('keeps the previous export when the new one fails', async () => {
    const { project, access, config, file, sql } = await create('shop_fail');
    await exportDatabase(project, access);
    const before = await readFile(file, 'utf8');
    const wrong = exportDatabase(project, { ...access, stored: 'not-the-password' });
    // A container may trust its own users.
    await wrong.catch((error: unknown) => {
      expect(error).toMatchObject({ code: 'database-failed' });
      expect(String(error)).not.toContain('not-the-password');
    });
    const fill =
      engine === 'mysql'
        ? "INSERT INTO clients SELECT 10 + a.help_topic_id, REPEAT('x', 190) FROM mysql.help_topic a LIMIT 500"
        : "INSERT INTO clients SELECT 10 + i, repeat('x', 190) FROM generate_series(1, 9000) i";
    await sql(fill);
    if (engine === 'postgresql')
      await expect(
        exportDatabase(project, { ...access, config: { ...config, limitMb: 1 } }),
      ).rejects.toMatchObject({ code: 'database-too-large' });
    await expect(
      exportDatabase(project, { ...access, config: { ...config, tables: ['missing'] } }),
    ).rejects.toMatchObject({ code: 'database-failed' });
    expect(await readFile(file, 'utf8')).toBe(before);
    expect(await readdir(path.dirname(file))).toEqual(['shop_fail.sql']);
  });

  it('is put back after a copy of its current state, once its name was typed', async () => {
    const { project, access, sql, file } = await create('shop_back');
    await exportDatabase(project, access);
    await sql("UPDATE clients SET name = 'Changed since'");
    const wanted = { file: exportPath('shop_back'), confirmed: 'shop' };
    await expect(restoreDatabase(project, access, wanted)).rejects.toMatchObject({
      code: 'invalid-input',
    });
    expect(await kept(project)).toEqual([]);
    const confirmed = { ...wanted, confirmed: 'shop_back' };
    const { backup } = await restoreDatabase(project, access, confirmed);
    expect(await sql('SELECT name FROM clients WHERE id = 1')).toContain('Zoé');
    expect(await sql('SELECT count(*) FROM orders')).toBe('1');
    expect(await readFile(path.join(backup, 'shop_back.sql'), 'utf8')).toContain('Changed since');

    // A file from elsewhere cannot start a program.
    const mark = `/tmp/doublepush-${engine}-${Date.now()}`;
    for (const line of [`\\! touch ${mark}`, `system touch ${mark}`]) {
      await writeFile(file, `${await readFile(file, 'utf8')}\n${line}\n`);
      await expect(restoreDatabase(project, access, confirmed)).rejects.toMatchObject({
        code: 'database-failed',
      });
    }
    await expect(access_(mark, project, access.config)).rejects.toThrow();
  });
});

/** Looks for a file where the client runs. */
async function access_(file: string, project: Project, { place }: DatabaseConfig): Promise<void> {
  if (place.kind === 'local') return access(file);
  const { runTool, findProgram } = await import('../../src/platform/programs');
  const program = await findProgram(place.runtime);
  if (!program) throw new TypeError('No container program.');
  const { code } = await runTool(
    { file: program.file, args: ['exec', place.name, 'test', '-e', file] },
    { cwd: project.store.directory, env: process.env },
  );
  if (code !== 0) throw new Error('missing');
}
