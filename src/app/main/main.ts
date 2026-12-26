import { app } from 'electron';
import path from 'node:path';
import { KEYRING_SWITCH, needsKeyringSwitch } from '../../platform/desktop';
import { dataDirectory } from '../../platform/paths';

/**
 * The same program plays three parts. Git starts it to check a push, or to ask for a token: it
 * then answers and leaves before Electron looks for a screen, so this also works over SSH.
 * Otherwise it is the application.
 */
const PARTS = { '--pre-push-check': './pre-push.mjs', '--credential-relay': './credential.mjs' };
const part = Object.entries(PARTS).find(([flag]) => process.argv.includes(flag));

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
  app.setPath('userData', path.join(dataDirectory(), 'interface'));
  const [name, value] = KEYRING_SWITCH;
  if (needsKeyringSwitch() && !app.commandLine.hasSwitch(name))
    app.commandLine.appendSwitch(name, value);

  if (app.requestSingleInstanceLock()) {
    const { registerScheme, startApplication } = await import('./application');
    registerScheme();
    void app.whenReady().then(startApplication);
  } else app.quit();
}
