import { app } from 'electron';
import path from 'node:path';
import { KEYRING_SWITCH, needsKeyringSwitch } from '../../platform/desktop';
import { findInstallation, leaveAppImage } from '../../platform/installation';
import { dataDirectory } from '../../platform/paths';

const appImage = leaveAppImage();

/**
 * The same program plays three parts. Git starts it to check a push, or to ask for a token: it
 * then answers and leaves before Electron looks for a screen, so this also works over SSH.
 * Otherwise it is the application.
 */
const PARTS = { '--pre-push-check': './pre-push.mjs', '--credential-relay': './credential.mjs' };
const part = Object.entries(PARTS).find(([flag]) => process.argv.includes(flag));

/** Asked by hand, or by the launcher of the AppImage where the system refuses the sandbox. */
const isUnprotected = (): boolean =>
  app.commandLine.hasSwitch('no-sandbox') || process.env['ELECTRON_DISABLE_SANDBOX'] !== undefined;

if (part) {
  const [flag, file] = part;
  app.disableHardwareAcceleration();
  process.argv = [process.execPath, flag, ...process.argv.slice(process.argv.indexOf(flag) + 1)];
  try {
    await import(new URL(file, import.meta.url).href);
  } catch {
    process.exitCode = 1;
  }
  // Once everything is written: Git reads the answer until the end.
  process.stdout.write('', () => {
    app.exit(Number(process.exitCode ?? 0));
  });
} else {
  app.setName('DoublePush');
  // Windows only shows notifications of an application it knows, by its shortcut.
  app.setAppUserModelId('io.github.kikoulouche.doublepush');
  app.setPath('userData', path.join(dataDirectory(), 'interface'));
  const [name, value] = KEYRING_SWITCH;
  if (needsKeyringSwitch() && !app.commandLine.hasSwitch(name))
    app.commandLine.appendSwitch(name, value);

  if (isUnprotected()) {
    const { refuseToStart } = await import('./unprotected');
    void app.whenReady().then(refuseToStart);
  } else if (app.requestSingleInstanceLock()) {
    const { registerScheme, startApplication } = await import('./application');
    const installation = findInstallation({ isPackaged: app.isPackaged, appImage });
    registerScheme();
    void app.whenReady().then(() => startApplication(installation));
  } else app.quit();
}
