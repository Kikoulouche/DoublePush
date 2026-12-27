import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** How this copy was installed. It decides who may replace it. */
export const INSTALL_KINDS = [
  'source',
  'nsis',
  'portable',
  'appimage',
  'deb',
  'rpm',
  'pacman',
  'aur',
] as const;
export type InstallKind = (typeof INSTALL_KINDS)[number];

export interface Installation {
  kind: InstallKind;
  /** The file to start again: inside an AppImage, the program itself lives in a temporary place. */
  executable: string;
}

const isInside = (folder: string, file: string): boolean =>
  !path.relative(folder, file).startsWith('..') && !path.isAbsolute(path.relative(folder, file));

/**
 * Takes this process out of its AppImage. The launcher puts its own folders first in several
 * variables: Git, the editor or the terminal would then load the libraries of DoublePush, from a
 * place that vanishes with it. Returns the file of the AppImage.
 *
 * These variables are inherited: started from another AppImage, DoublePush would otherwise take
 * that one for itself, and have it answer to Git.
 */
export function leaveAppImage(
  env: NodeJS.ProcessEnv = process.env,
  program = process.execPath,
): string | undefined {
  const { APPDIR: folder, APPIMAGE: file } = env;
  if (folder === undefined || !path.isAbsolute(folder) || !isInside(folder, program))
    return undefined;
  for (const name of ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']) {
    const kept = (env[name] ?? '')
      .split(':')
      .filter((item) => item !== '' && !(path.isAbsolute(item) && isInside(folder, item)));
    // Not assigned when empty: an empty folder means the current one.
    if (kept.length > 0) env[name] = kept.join(':');
    else Reflect.deleteProperty(env, name);
  }
  for (const name of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']) Reflect.deleteProperty(env, name);
  return file !== undefined && path.isAbsolute(file) ? file : undefined;
}

/** Written in the packages by their recipe. */
function packageType(resources: string): InstallKind | undefined {
  try {
    const type = readFileSync(path.join(resources, 'package-type'), 'utf8').trim();
    return INSTALL_KINDS.find((kind) => kind === type);
  } catch {
    return undefined;
  }
}

export function findInstallation(options: {
  isPackaged: boolean;
  appImage: string | undefined;
  program?: string;
  resources?: string;
  platform?: NodeJS.Platform;
}): Installation {
  const { program = process.execPath, platform = process.platform, appImage } = options;
  const { resources = path.join(path.dirname(program), 'resources') } = options;
  if (!options.isPackaged) return { kind: 'source', executable: program };
  if (appImage !== undefined) return { kind: 'appimage', executable: appImage };
  if (platform === 'win32') {
    const uninstaller = path.join(path.dirname(program), 'Uninstall DoublePush.exe');
    return { kind: existsSync(uninstaller) ? 'nsis' : 'portable', executable: program };
  }
  // An extracted folder is replaced by hand, like the portable version.
  return { kind: packageType(resources) ?? 'portable', executable: program };
}
