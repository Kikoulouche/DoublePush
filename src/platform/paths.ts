import os from 'node:os';
import path from 'node:path';

interface Host {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
}

const currentHost = (): Host => ({
  platform: process.platform,
  env: process.env,
  home: os.homedir(),
});

/** XDG requires relative values to be ignored. */
function xdg(value: string | undefined, fallback: string): string {
  return value && path.posix.isAbsolute(value) ? value : fallback;
}

export function dataDirectory(host: Host = currentHost()): string {
  if (host.platform === 'win32') {
    const local = host.env['LOCALAPPDATA'] ?? path.win32.join(host.home, 'AppData', 'Local');
    return path.win32.join(local, 'DoublePush');
  }
  const base = xdg(host.env['XDG_DATA_HOME'], path.posix.join(host.home, '.local', 'share'));
  return path.posix.join(base, 'doublepush');
}

export function configDirectory(host: Host = currentHost()): string {
  if (host.platform === 'win32') return path.win32.join(dataDirectory(host), 'config');
  const base = xdg(host.env['XDG_CONFIG_HOME'], path.posix.join(host.home, '.config'));
  return path.posix.join(base, 'doublepush');
}
