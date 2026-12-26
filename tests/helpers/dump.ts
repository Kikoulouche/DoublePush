import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { onTestFinished } from 'vitest';
import type { DatabaseConfig } from '../../src/core/database/config';

/**
 * Programs that look like those of MariaDB. They note their arguments, and what the file of
 * options said. No Windows version: DoublePush only starts .exe files there.
 */
export async function installFakeDatabase(directory: string): Promise<{
  /** What the next export writes. */
  data: string;
  /** What the client was given to read. */
  restored: string;
  calls: string;
  /** Makes the export fail while the file exists. */
  broken: string;
}> {
  const folder = path.join(directory, 'programs');
  await mkdir(folder);
  const files = {
    data: path.join(folder, 'data.sql'),
    restored: path.join(folder, 'restored.sql'),
    calls: path.join(folder, 'calls.txt'),
    broken: path.join(folder, 'broken'),
  };
  const start = `#!/bin/sh
for option in "$@"; do case "$option" in --defaults-file=*) cat "\${option#*=}" >> '${files.calls}';; esac; done
echo "$0 $*" >> '${files.calls}'
`;
  const fail = `if [ -e '${files.broken}' ]; then echo "No access with S3cret-of-the-base" >&2; exit 2; fi`;
  const dump = `${start}${fail}
echo "-- MariaDB dump 10.19"; cat '${files.data}'; echo "-- Dump completed"\n`;
  await writeFile(path.join(folder, 'mariadb-dump'), dump);
  await writeFile(path.join(folder, 'mariadb'), `${start}cat > '${files.restored}'\n`);
  for (const name of ['mariadb-dump', 'mariadb']) await chmod(path.join(folder, name), 0o755);
  await writeFile(files.data, "INSERT INTO customers VALUES ('Ada');\n");
  const before = process.env['PATH'];
  process.env['PATH'] = `${folder}${path.delimiter}${before ?? ''}`;
  onTestFinished(() => {
    process.env['PATH'] = before;
  });
  return files;
}

export const DATABASE_PASSWORD = 'S3cret-of-the-base';

export const databaseConfig = (change: Partial<DatabaseConfig> = {}): DatabaseConfig => ({
  engine: 'mysql',
  place: { kind: 'local', host: '127.0.0.1', port: 3306 },
  database: 'shop',
  user: 'app',
  password: { from: 'stored' },
  tables: [],
  content: 'everything',
  limitMb: 10,
  ...change,
});
