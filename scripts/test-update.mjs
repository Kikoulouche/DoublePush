import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Makes two real AppImages that look for their versions on this machine, and updates one. */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VERSIONS = ['0.0.1', '0.0.2'];
const folder = await mkdtemp(path.join(os.tmpdir(), 'doublepush-update-'));

const run = (command, args, env = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args[0]}: ${code}`));
    });
  });

try {
  await run(process.execPath, ['scripts/build-app.mjs', '--updates-from=http://127.0.0.1:47231']);
  await Promise.all(
    VERSIONS.map((version) =>
      run(process.execPath, [
        ...['node_modules/electron-builder/cli.js', '--linux', 'AppImage'],
        `-c.extraMetadata.version=${version}`,
        `-c.directories.output=${path.join(folder, version)}`,
      ]),
    ),
  );
  const files = VERSIONS.map((version) =>
    path.join(folder, version, `DoublePush-${version}-x86_64.AppImage`),
  );
  await run(
    'sh',
    [
      ...['scripts/virtual-screen.sh', 'node', 'node_modules/vitest/vitest.mjs', 'run'],
      ...['--config', 'vitest.packages.config.ts', 'update.test'],
    ],
    { TEST_UPDATE_FILES: files.join(':') },
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await rm(folder, { recursive: true, force: true });
  // out/ goes back to the usual addresses.
  await run(process.execPath, ['scripts/build-app.mjs']);
}
