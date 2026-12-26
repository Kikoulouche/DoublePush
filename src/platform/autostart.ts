import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from '../core/storage/files';

/** Tells the application that the system started it, not the user. */
export const AT_LOGIN = '--at-login';

/**
 * One argument of an "Exec" line (Desktop Entry Specification): quoted, then escaped once more
 * as every text of the file is. "%" would announce a field.
 */
const quoted = (argument: string): string =>
  `"${argument
    .replace(/[\\"`$]/g, '\\$&')
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '%%')}"`;

export const desktopEntry = (command: readonly string[]): string =>
  [
    '[Desktop Entry]',
    'Type=Application',
    'Name=DoublePush',
    `Exec=${command.map(quoted).join(' ')}`,
    'Icon=doublepush',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');

export const autostartFile = (configHome: string): string =>
  path.join(configHome, 'autostart', 'doublepush.desktop');

/** Desktops turn an entry off by writing it in the file, rather than by deleting it. */
export async function isAutostarted(configHome: string): Promise<boolean> {
  const text = await readFile(autostartFile(configHome), 'utf8').catch(() => '');
  return text !== '' && !/^(Hidden *= *true|X-GNOME-Autostart-enabled *= *false)\s*$/m.test(text);
}

/** XDG autostart, for Linux. Windows has a function of its own, that Electron calls. */
export async function setAutostart(
  configHome: string,
  command: readonly string[] | null,
): Promise<void> {
  const file = autostartFile(configHome);
  if (command === null) {
    await rm(file, { force: true });
    return;
  }
  const wanted = desktopEntry(command);
  if ((await readFile(file, 'utf8').catch(() => '')) === wanted) return;
  await mkdir(path.dirname(file), { recursive: true });
  await writeAtomic(file, wanted, 0o644);
}
