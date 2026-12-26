/**
 * On Linux, tokens go through the Secret Service, which KWallet, GNOME Keyring and KeePassXC all
 * provide. Left to itself on KDE, Electron looks for the older KWallet interface, which its
 * current encryption functions no longer support: they would then fall back on a fixed key.
 */
export const KEYRING_SWITCH = ['password-store', 'gnome-libsecret'] as const;

export const needsKeyringSwitch = (platform = process.platform): boolean => platform === 'linux';

/** The file to start again: inside an AppImage, the program itself lives in a temporary place. */
export const executable = (env: NodeJS.ProcessEnv = process.env): string =>
  (process.platform === 'linux' ? env['APPIMAGE'] : undefined) ?? process.execPath;
