import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Installs each package in a clean system, uses it, then removes it:
 *   node scripts/test-packages.mjs <folder of the packages> [system...]
 * Containers share the network of this machine, where the servers of the tests are.
 */
const engine = process.env.CONTAINER_ENGINE ?? 'podman';
const [folder = 'dist', ...chosen] = process.argv.slice(2);
const packages = path.resolve(folder);

const apt = {
  kind: 'deb',
  file: /-amd64\.deb$/,
  prepare: 'apt-get update -qq',
  install: (file) => `apt-get install -y -qq --no-install-recommends "${file}"`,
  tools: 'apt-get install -y -qq --no-install-recommends xvfb xauth dbus',
  remove: 'apt-get purge -y -qq doublepush',
};
const SYSTEMS = {
  debian: { image: 'docker.io/library/debian:stable-slim', ...apt },
  ubuntu: { image: 'docker.io/library/ubuntu:24.04', ...apt },
  fedora: {
    image: 'registry.fedoraproject.org/fedora:latest',
    kind: 'rpm',
    file: /-x86_64\.rpm$/,
    prepare: 'true',
    install: (file) => `dnf install -y -q --setopt=install_weak_deps=False "${file}"`,
    tools: 'dnf install -y -q xorg-x11-server-Xvfb xorg-x11-xauth dbus-daemon',
    remove: 'dnf remove -y -q doublepush',
  },
  opensuse: {
    image: 'registry.opensuse.org/opensuse/tumbleweed:latest',
    kind: 'rpm',
    file: /-x86_64\.rpm$/,
    prepare: 'zypper -q refresh',
    install: (file) => `zypper -q -n install --no-recommends --allow-unsigned-rpm "${file}"`,
    tools:
      'zypper -q -n install --no-recommends --force-resolution xvfb-run xauth dbus-1-daemon dejavu-fonts',
    remove: 'zypper -q -n remove doublepush',
  },
  arch: {
    image: 'docker.io/library/archlinux:latest',
    kind: 'pacman',
    file: /\.pkg\.tar\.zst$/,
    prepare: 'pacman -Syu --noconfirm --noprogressbar',
    install: (file) => `pacman -U --noconfirm --noprogressbar "${file}"`,
    tools: 'pacman -S --noconfirm --noprogressbar --needed xorg-server-xvfb xorg-xauth',
    remove: 'pacman -R --noconfirm doublepush',
  },
};

/** Nothing of the package may be missing, before the tools of the tests bring anything. */
const LIBRARIES = `cd /opt/DoublePush && ! { ldd doublepush chrome_crashpad_handler ./*.so* | grep 'not found'; }`;
const INSTALLED = `test -x /usr/bin/doublepush && test -f /usr/share/applications/doublepush.desktop \
  && test -f /usr/share/icons/hicolor/256x256/apps/doublepush.png \
  && test -f /usr/share/metainfo/io.github.kikoulouche.DoublePush.metainfo.xml`;
const REMOVED = `! ls -d /opt/DoublePush /usr/bin/doublepush /usr/share/applications/doublepush.desktop 2>/dev/null`;

function run(command, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { env: { ...process.env, ...options.env } });
    let text = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => {
        text += chunk;
      });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, text });
    });
  });
}

async function check(name) {
  // The containers share the network, and with it the names of the screens.
  const display = 200 + (process.pid % 1000) * 10 + Object.keys(SYSTEMS).indexOf(name);
  const system = SYSTEMS[name];
  const file = (await readdir(packages)).find((item) => system.file.test(item));
  if (!file) throw new Error(`No package for ${name} in ${packages}`);
  const container = `doublepush-package-${name}-${process.pid}`;
  // At the same place on both sides: the paths of the projects are written in their hooks.
  const shared = await mkdtemp(path.join(os.tmpdir(), 'doublepush-package-'));
  const must = async (step, command, options) => {
    const started = Date.now();
    const { code, text } = await run(command, options);
    if (code !== 0) throw new Error(`${name}, ${step}:\n${text.slice(-4000)}`);
    console.log(`${name}: ${step} (${Math.round((Date.now() - started) / 1000)} s)`);
    return text;
  };
  const asRoot = (step, command) =>
    must(step, [engine, 'exec', '--user', 'root', container, 'sh', '-c', command]);
  try {
    await must('start', [
      ...[engine, 'run', '--detach', '--rm', '--name', container, '--network', 'host'],
      // The user of this machine, so that the shared files belong to them on both sides.
      ...['--userns', 'keep-id', '--shm-size', '512m'],
      // Lets the sandbox of the application work inside the one of the container.
      ...['--security-opt', 'seccomp=unconfined', '--security-opt', 'unmask=ALL'],
      ...['--security-opt', 'label=disable'],
      ...['--volume', `${shared}:${shared}`, '--volume', `${packages}:/packages:ro`],
      ...['--env', 'DEBIAN_FRONTEND=noninteractive', system.image, 'sleep', '3600'],
    ]);
    await asRoot('prepare', system.prepare);
    await asRoot('install', system.install(`/packages/${file}`));
    await asRoot('libraries', LIBRARIES);
    await asRoot('files', INSTALLED);
    await asRoot('tools of the tests', system.tools);
    const start = `#!/bin/sh\nexport HOME=/tmp/home\nmkdir -p $HOME\nexec dbus-run-session -- xvfb-run -n ${display} -s '-screen 0 1400x1000x24' doublepush "$@"\n`;
    await asRoot(
      'launcher',
      `cat > /usr/local/bin/start-test <<'END'\n${start}END\nchmod +x /usr/local/bin/start-test`,
    );
    await must(
      'use',
      [
        process.execPath,
        'node_modules/vitest/vitest.mjs',
        'run',
        '--config',
        'vitest.packages.config.ts',
        'package.test',
      ],
      {
        env: {
          TMPDIR: shared,
          TEST_PACKAGE_PREFIX: JSON.stringify([engine, 'exec', container]),
          TEST_PACKAGE_PROGRAM: 'start-test',
          TEST_PACKAGE_KIND: system.kind,
        },
      },
    );
    await asRoot('remove', system.remove);
    await asRoot('nothing left', REMOVED);
    return true;
  } catch (error) {
    console.error(error.message);
    return false;
  } finally {
    await run([engine, 'rm', '--force', '--time', '1', container]);
    await rm(shared, { recursive: true, force: true });
  }
}

const names = chosen.length > 0 ? chosen : Object.keys(SYSTEMS);
const results = await Promise.all(names.map(check));
for (const [at, name] of names.entries())
  console.log(`${results[at] ? 'ok    ' : 'FAILED'} ${name}`);
process.exitCode = results.every(Boolean) ? 0 : 1;
