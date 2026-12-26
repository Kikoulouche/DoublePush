import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Runs tests/real against a real Forgejo, in a container removed afterwards. */
const IMAGE = 'codeberg.org/forgejo/forgejo:15.0.15-rootless';
const engine = process.env.CONTAINER_ENGINE ?? 'podman';
const name = `doublepush-forgejo-${process.pid}`;
const port = 20_000 + (process.pid % 20_000);
const url = `http://127.0.0.1:${port}`;
const run = (...args) => execFileSync(engine, args, { encoding: 'utf8' }).trim();
const admin = (...args) => run('exec', name, 'forgejo', 'admin', 'user', ...args);
const token = (label, scopes) => {
  const options = ['--username', 'tester', '--token-name', label, '--scopes', scopes, '--raw'];
  return admin('generate-access-token', ...options)
    .split('\n')
    .at(-1);
};

const settings = {
  security__INSTALL_LOCK: 'true',
  database__DB_TYPE: 'sqlite3',
  server__ROOT_URL: `${url}/`,
};
const variables = Object.entries(settings).flatMap(([key, value]) => [
  '-e',
  `FORGEJO__${key}=${value}`,
]);
run('run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${port}:3000`, ...variables, IMAGE);
try {
  const deadline = Date.now() + 60_000;
  while (
    !(await fetch(`${url}/api/healthz`).then(
      (r) => r.ok,
      () => false,
    ))
  ) {
    if (Date.now() > deadline) throw new Error('Forgejo did not start.');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  const user = ['--username', 'tester', '--password', 'only-for-this-test-1'];
  admin('create', ...user, '--email', 'tester@example.invalid', '--must-change-password=false');
  const { status } = spawnSync(
    process.execPath,
    [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--config',
      'vitest.real.config.ts',
      'tests/real/forgejo.test.ts',
    ],
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      stdio: 'inherit',
      env: {
        ...process.env,
        TEST_FORGEJO_URL: url,
        TEST_FORGEJO_TOKEN: token('all', 'read:user,write:user,write:repository'),
        TEST_FORGEJO_LIMITED_TOKEN: token('limited', 'write:repository'),
      },
    },
  );
  process.exitCode = status ?? 1;
} finally {
  run('rm', '-f', name);
}
