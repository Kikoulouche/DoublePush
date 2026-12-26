import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { findProgram, runTool, type Program } from '../../platform/programs';
import { DoublePushError } from '../errors';
import { MASK, redactUrls } from '../redact';
import { privateDirectory } from '../storage/files';
import type { DatabaseConfig } from './config';

/** What a program is wanted for. The first one found is used. */
const PROGRAMS = {
  mysql: {
    dump: ['mariadb-dump', 'mysqldump'],
    client: ['mariadb', 'mysql'],
  },
  postgresql: { dump: ['pg_dump'], client: ['psql'] },
} as const;

/** Set by the user for other programs, they would change where these ones connect. */
const isForeign = (name: string): boolean => /^(PG|MYSQL_|MARIADB_|LIBMYSQL_)/i.test(name);

function environment(): NodeJS.ProcessEnv {
  const kept = Object.entries(process.env).filter(([name]) => !isForeign(name));
  return { ...Object.fromEntries(kept), LC_ALL: 'C' };
}

const isLoopback = (host: string): boolean =>
  host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);

/** The file that holds the password, in the format each family of programs expects. */
function credentialsOf({ engine, place, user }: DatabaseConfig, password: string): string {
  if (/[\0\r\n]/.test(password))
    throw new DoublePushError('invalid-input', 'A password must fit on one line.');
  if (engine === 'postgresql') return `*:*:*:*:${password.replace(/[\\:]/g, '\\$&')}\n`;
  const quoted = (text: string): string => `"${text.replace(/[\\"]/g, '\\$&')}"`;
  const lines = ['[client]', `user=${quoted(user)}`, `password=${quoted(password)}`];
  if (place.kind === 'local') {
    lines.push(`host=${quoted(place.host)}`, `port=${place.port}`, 'protocol=tcp');
    // Recent clients demand a certificate, which a server of this machine seldom has.
    if (isLoopback(place.host)) lines.push('loose-ssl-verify-server-cert=0');
  }
  return lines.join('\n') + '\n';
}

/**
 * Runs in the container. The credentials come first on the standard input, up to an empty line:
 * they are in no argument, and "printf" belongs to the shell itself. $1: programs, $2: engine.
 */
const IN_CONTAINER = `set -eu
umask 077
file=$(mktemp)
trap 'rm -f "$file"' EXIT
trap 'exit 1' HUP INT TERM PIPE
while IFS= read -r line && [ -n "$line" ]; do printf '%s\\n' "$line" >> "$file"; done
tool=
for name in $1; do
  if command -v "$name" > /dev/null 2>&1; then tool=$name; break; fi
done
[ -n "$tool" ] || exit 127
engine=$2
shift 2
if [ "$engine" = mysql ]; then "$tool" --defaults-file="$file" "$@"
else PGPASSFILE="$file" "$tool" "$@"; fi`;

export interface RunOptions {
  /** A private folder of DoublePush, for the time of the command. */
  temporary: string;
  password: string;
  input?: Readable;
  onOutput?: (chunk: Buffer) => Promise<void> | void;
  signal?: AbortSignal | undefined;
}

export async function runDatabaseTool(
  config: DatabaseConfig,
  purpose: 'dump' | 'client',
  args: readonly string[],
  options: RunOptions,
): Promise<void> {
  const { password, signal } = options;
  const { engine, place, user } = config;
  const names = PROGRAMS[engine][purpose];
  const credentials = credentialsOf(config, password);
  const target =
    engine === 'postgresql'
      ? ['--no-password', `--username=${user}`].concat(
          place.kind === 'local' ? [`--host=${place.host}`, `--port=${place.port}`] : [],
        )
      : [];
  const common = {
    env: environment(),
    ...(options.input ? { then: options.input } : {}),
    ...(options.onOutput ? { onOutput: options.onOutput } : {}),
    signal,
  };

  await privateDirectory(options.temporary);
  const folder = await mkdtemp(path.join(options.temporary, 'base-'));
  try {
    let program: Program | undefined;
    let input = '';
    if (place.kind === 'container') {
      program = await findProgram(place.runtime);
      input = `${credentials}\n`;
      if (program)
        program = {
          file: program.file,
          args: [
            ...['exec', '-i', place.name, 'sh', '-c', IN_CONTAINER, 'sh'],
            ...[names.join(' '), engine, ...target, ...args],
          ],
        };
    } else {
      for (const name of names) program ??= await findProgram(name);
      const file = path.join(folder, 'identifiants');
      await writeFile(file, credentials, { mode: 0o600, flag: 'wx' });
      if (engine === 'postgresql') common.env['PGPASSFILE'] = file;
      const first = engine === 'mysql' ? [`--defaults-file=${file}`] : [];
      if (program) program = { file: program.file, args: [...first, ...target, ...args] };
    }
    const wanted = place.kind === 'container' ? place.runtime : names.join(', ');
    if (!program) throw new DoublePushError('program-missing', `Not installed: ${wanted}`);

    const { code, stderr } = await runTool(program, { cwd: folder, input, ...common });
    if (code === 127 && place.kind === 'container')
      throw new DoublePushError('program-missing', `Not in the container: ${names.join(', ')}`);
    if (code !== 0) throw new DoublePushError('database-failed', clean(stderr, password));
  } catch (error) {
    if (signal?.aborted) throw new DoublePushError('aborted', 'The operation was cancelled.');
    if (error instanceof DoublePushError) throw error;
    const message = error instanceof Error ? error.message : '';
    throw new DoublePushError('database-failed', clean(message, password));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** What the program said, without the password, nor the lines of the database it may quote. */
function clean(text: string, password: string): string {
  const hidden = password === '' ? text : text.replaceAll(password, MASK);
  const lines = redactUrls(hidden)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !/^(LINE \d+|CONTEXT|DETAIL|QUERY|\s+\^)/.test(line));
  return lines.slice(-6).join('\n').slice(0, 1000);
}

const CONTAINERS = /^([A-Za-z0-9][\w.-]*)\t(.*)$/;

/** The containers at work on this machine, to choose from. */
export async function listContainers(): Promise<
  { runtime: 'docker' | 'podman'; name: string; image: string }[]
> {
  const found = await Promise.all(
    (['docker', 'podman'] as const).map(async (runtime) => {
      const program = await findProgram(runtime);
      if (!program) return [];
      const chunks: Buffer[] = [];
      const args = ['ps', '--format', '{{.Names}}\t{{.Image}}'];
      try {
        const { code } = await runTool(
          { file: program.file, args },
          {
            cwd: path.parse(process.cwd()).root,
            env: environment(),
            onOutput: (chunk) => void chunks.push(chunk),
            signal: AbortSignal.timeout(10_000),
          },
        );
        if (code !== 0) return [];
      } catch {
        return []; // installed, but not running
      }
      const lines = Buffer.concat(chunks).toString('utf8').split('\n');
      return lines.flatMap((line) => {
        const [, name, image = ''] = CONTAINERS.exec(line) ?? [];
        return name === undefined ? [] : [{ runtime, name, image }];
      });
    }),
  );
  return found.flat();
}
