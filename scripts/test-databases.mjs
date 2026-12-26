import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/**
 * Exports and restores real databases, in containers that only live for the time of the tests:
 * from this machine through "podman exec", and from a container that has the usual programs.
 */
const run = promisify(execFile);
const podman = async (...args) => (await run('podman', args)).stdout.trim();
const root = fileURLToPath(new URL('..', import.meta.url));
const pod = `doublepush-databases-${randomBytes(3).toString('hex')}`;
// Every character that has a meaning in one of the files that hold it.
const password = `p"a'#\\ s;$x:=${randomBytes(4).toString('hex')}é`;
const name = (server) => `${pod}-${server}`;

// In memory: nothing is worth keeping.
const TEMPORARY = ['/var/lib/mysql', '/var/lib/postgresql/data'].flatMap((at) => ['--tmpfs', at]);

const start = (server, image, env, ...args) =>
  podman(
    'run',
    '-d',
    '--pod',
    pod,
    '--name',
    name(server),
    ...TEMPORARY,
    '-e',
    env,
    image,
    ...args,
  );

async function until(server, ...command) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      return await podman('exec', name(server), ...command);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw new Error(`${server} did not start: ${await podman('logs', '--tail', '20', name(server))}`);
}

const vitest = (command, args, env = {}) =>
  new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, ...env },
    });
    child.on('close', resolve);
  });

const test = ['run', '--config', 'vitest.real.config.ts', 'tests/real/databases.test.ts'];

/** The start scripts of the images do not support such a password: a user gets it afterwards. */
async function createUser(server, client, port) {
  const quoted = password.replace(/[\\']/g, '\\$&');
  const sql = `CREATE USER tester@'%' IDENTIFIED BY '${quoted}'; GRANT ALL ON *.* TO tester@'%';`;
  const command = `MYSQL_PWD=start ${client} -h127.0.0.1 -P${port} -uroot`;
  await until(server, 'sh', '-c', `${command} -e 'SELECT 1'`);
  const child = run('podman', ['exec', '-i', name(server), 'sh', '-c', command]);
  child.child.stdin.end(sql);
  await child;
}

try {
  await podman('pod', 'create', '--name', pod);
  await Promise.all([
    start('mariadb', 'docker.io/library/mariadb:11.8', 'MARIADB_ROOT_PASSWORD=start').then(() =>
      createUser('mariadb', 'mariadb', 3306),
    ),
    start(
      'mysql',
      'docker.io/library/mysql:8.4',
      'MYSQL_ROOT_PASSWORD=start',
      '--port=3307',
      '--mysqlx=OFF',
    ).then(() => createUser('mysql', 'mysql', 3307)),
    start('postgres', 'docker.io/library/postgres:17-alpine', `POSTGRES_PASSWORD=${password}`).then(
      () => until('postgres', 'pg_isready', '-h', '127.0.0.1'),
    ),
  ]);
  const inside = (title, engine, server) => ({
    title: `${title}, in a container`,
    engine,
    place: { kind: 'container', runtime: 'podman', name: name(server) },
  });
  const local = (title, engine, port) => ({
    title: `${title}, from the machine`,
    engine,
    place: { kind: 'local', host: '127.0.0.1', port },
  });
  const outsideServers = [
    inside('MariaDB', 'mysql', 'mariadb'),
    inside('MySQL', 'mysql', 'mysql'),
    inside('PostgreSQL', 'postgresql', 'postgres'),
  ];
  const localServers = [
    local('MariaDB', 'mysql', 3306),
    local('MySQL', 'mysql', 3307),
    local('PostgreSQL', 'postgresql', 5432),
  ];
  // Not as root: the tests must also be right for an ordinary user.
  const prepare =
    'apt-get update -qq && apt-get install -y -qq --no-install-recommends git ca-certificates mariadb-client postgresql-client > /dev/null' +
    ' && mkdir /work && cd /src && tar -c --exclude=./.git --exclude=./out . | tar -x -C /work && chown -R node /work' +
    ` && cd /work && exec su node -s /bin/sh -c 'exec node node_modules/vitest/vitest.mjs ${test.join(' ')}'`;
  const results = await Promise.all([
    vitest('node', ['node_modules/vitest/vitest.mjs', ...test], {
      TEST_DATABASES: JSON.stringify(outsideServers),
      TEST_DATABASE_PASSWORD: password,
    }),
    vitest(
      'podman',
      [
        ...['run', '--rm', '--pod', pod, '--name', name('client'), '-v', `${root}:/src:ro`],
        // By name only: the tests look for the password in the arguments of every program.
        ...['-e', 'TEST_DATABASES', '-e', 'TEST_DATABASE_PASSWORD'],
        ...['docker.io/library/node:22-trixie-slim', 'sh', '-c', prepare],
      ],
      { TEST_DATABASES: JSON.stringify(localServers), TEST_DATABASE_PASSWORD: password },
    ),
  ]);
  process.exitCode = results.every((code) => code === 0) ? 0 : 1;
} finally {
  await podman('pod', 'rm', '-f', '-t', '0', pod).catch(() => undefined);
}
