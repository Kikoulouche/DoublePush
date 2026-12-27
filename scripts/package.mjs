import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Makes the packages in dist/, each one in a container of its own, at the same time:
 *   node scripts/package.mjs [AppImage] [deb] [rpm] [pacman] [nsis] [zip]
 * On the machines of GitHub, electron-builder does it without any container.
 */
const engine = process.env.CONTAINER_ENGINE ?? 'podman';
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const IMAGE = 'doublepush-packager';
const ALL = ['AppImage', 'deb', 'rpm', 'pacman', 'nsis', 'zip'];
const WINDOWS = ['nsis', 'zip'];
const asked = process.argv.slice(2);
const targets = asked.length > 0 ? asked : ALL;
if (!targets.every((target) => ALL.includes(target)))
  throw new Error(`Choose in: ${ALL.join(', ')}`);

const run = (command, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT });
    let text = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => {
        text += chunk;
      });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(text);
      else reject(new Error(`${command} ${args[0]}: ${text.slice(-3000)}`));
    });
  });

const dist = path.join(ROOT, 'dist');
const cache = path.join(os.homedir(), '.cache', 'doublepush-packager');
await mkdir(dist, { recursive: true });
await mkdir(cache, { recursive: true });
await Promise.all([
  run(process.execPath, ['scripts/build-app.mjs']),
  run(engine, [
    'build',
    '--quiet',
    '--tag',
    IMAGE,
    '--file',
    'packaging/Containerfile',
    'packaging',
  ]),
]);

async function make(target) {
  const work = path.join(dist, `.${target}`);
  await rm(work, { recursive: true, force: true });
  await mkdir(work);
  await run(engine, [
    ...['run', '--rm', '--security-opt', 'label=disable'],
    ...['--volume', `${ROOT}:/app:ro`, '--volume', `${work}:/work`],
    ...['--volume', `${cache}:/root/.cache`, '--workdir', '/app', IMAGE],
    ...['node', 'node_modules/electron-builder/cli.js'],
    ...[WINDOWS.includes(target) ? '--win' : '--linux', target],
    '-c.directories.output=/work',
  ]);
  const made = (await readdir(work)).filter((name) => name.startsWith('DoublePush-'));
  if (made.length === 0) throw new Error(`${target}: nothing was made.`);
  for (const name of made) await rename(path.join(work, name), path.join(dist, name));
  await rm(work, { recursive: true, force: true });
  console.log(made.join('\n'));
}
// Alone, the first one fills the cache the others share.
const [first, ...others] = targets;
await make(first);
await Promise.all(others.map(make));

const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
const files = (await readdir(dist)).filter((name) => name.startsWith(`DoublePush-${version}-`));
const lines = [];
for (const name of files.sort()) {
  const hash = createHash('sha256').update(await readFile(path.join(dist, name)));
  lines.push(`${hash.digest('hex')}  ${name}`);
}
await writeFile(path.join(dist, 'SHA256SUMS'), lines.join('\n') + '\n');
