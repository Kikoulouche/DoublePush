import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  protocol,
  safeStorage,
  session,
  shell,
} from 'electron';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { translate, type Language, type TextKey } from '../../i18n';
import { executable } from '../../platform/desktop';
import { configDirectory, dataDirectory } from '../../platform/paths';
import { openProgram } from '../../platform/tools';
import type { Settings } from '../shared/schema';
import { DEFAULTS } from '../shared/settings';
import { themeOf } from '../shared/theme';
import { openSecretStore } from './keyring';
import { isOwnPage, ORIGIN, SCHEME, servePage } from './pages';
import { Service } from './service';
import { SettingsFile } from './settings';

const file = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
const MAXIMUM_CERTIFICATE = 65_536;
const MAXIMUM_DOCUMENT = 1_000_000;

const JSON_FILES = [{ name: 'JSON', extensions: ['json'] }];

/** Must be called before the application is ready. */
export function registerScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true } },
  ]);
}

const systemLanguage = (): Language =>
  app.getPreferredSystemLanguages()[0]?.toLowerCase().startsWith('fr') ? 'fr' : 'en';

function backgroundOf({ theme, customThemes }: Settings): string {
  const usual = nativeTheme.shouldUseDarkColors ? 'petrole' : 'brume';
  const system = nativeTheme.shouldUseHighContrastColors ? 'contraste' : usual;
  return themeOf(theme, system, customThemes).couleurs.fond;
}

/** Nothing but the interface can be loaded, and it gets no permission. */
function closeSession(): void {
  const { defaultSession } = session;
  protocol.handle(SCHEME, (request) => servePage(file('./renderer'), request));
  defaultSession.setPermissionRequestHandler((_, permission, answer) => {
    // Only to write: "Copy the report".
    answer(permission === 'clipboard-sanitized-write');
  });
  defaultSession.setPermissionCheckHandler(
    (_, permission) => permission === 'clipboard-sanitized-write',
  );
  defaultSession.webRequest.onBeforeRequest(({ url }, answer) => {
    answer({ cancel: !isOwnPage(url) && !url.startsWith('devtools:') });
  });
  app.on('web-contents-created', (_, contents) => {
    contents.on('will-navigate', (event) => {
      event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
}

export async function startApplication(): Promise<void> {
  closeSession();
  Menu.setApplicationMenu(null);
  const own = app.isPackaged ? [] : [app.getAppPath()];
  const settingsFile = new SettingsFile(configDirectory());
  const readSettings = (): Promise<Settings> => settingsFile.read().catch(() => DEFAULTS);
  const text = async (key: TextKey): Promise<string> => {
    const { language } = await readSettings();
    return translate(language === 'system' ? systemLanguage() : language, key);
  };

  const { store, tokens } = await openSecretStore(configDirectory(), safeStorage);
  let window: BrowserWindow | undefined;

  const choose = async (options: Electron.OpenDialogOptions): Promise<string | undefined> => {
    const { canceled, filePaths } = await (window
      ? dialog.showOpenDialog(window, options)
      : dialog.showOpenDialog(options));
    return canceled ? undefined : filePaths[0];
  };

  const show = (): void => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  };

  const service = new Service({
    dataDirectory: dataDirectory(),
    configDirectory: configDirectory(),
    secrets: store,
    tokens,
    runner: { command: executable(), args: [...own, '--pre-push-check'] },
    credentialHelper: { command: executable(), args: [...own, '--credential-relay'] },
    version: app.getVersion(),
    systemLanguage: systemLanguage(),
    desktop: {
      chooseFolder: async (start) =>
        choose({
          title: await text('dialog.folder'),
          properties: ['openDirectory'],
          ...(start === undefined ? {} : { defaultPath: start }),
        }),
      chooseProgram: async () =>
        choose({ title: await text('dialog.program'), properties: ['openFile'] }),
      start: (program, cwd) => openProgram(program, { cwd }),
      openDocument: async () => {
        const chosen = await choose({
          title: await text('dialog.document'),
          properties: ['openFile'],
          filters: JSON_FILES,
        });
        if (chosen === undefined) return undefined;
        return (await stat(chosen)).size > MAXIMUM_DOCUMENT ? '' : readFile(chosen, 'utf8');
      },
      saveDocument: async (name, content) => {
        const options = { defaultPath: name, filters: JSON_FILES };
        const { canceled, filePath } = await (window
          ? dialog.showSaveDialog(window, options)
          : dialog.showSaveDialog(options));
        if (canceled || filePath === '') return false;
        await writeFile(filePath, content, { mode: 0o600 });
        return true;
      },
      isFocused: () => window?.isFocused() ?? false,
      notify: (title, body) => {
        if (!Notification.isSupported()) return false;
        const notification = new Notification({ title, body, icon: file('./icon.png') });
        notification.on('click', show);
        notification.show();
        return true;
      },
      chooseCertificate: async () => {
        const chosen = await choose({
          title: await text('dialog.certificate'),
          properties: ['openFile'],
          filters: [{ name: 'PEM', extensions: ['pem', 'crt', 'cer'] }],
        });
        if (chosen === undefined) return undefined;
        return (await stat(chosen)).size > MAXIMUM_CERTIFICATE ? '' : readFile(chosen, 'utf8');
      },
      openFolder: async (folder) => {
        const problem = await shell.openPath(folder);
        if (problem !== '') throw new Error(problem);
      },
      openText: async (target) => {
        const problem = await shell.openPath(target);
        if (problem !== '') throw new Error(problem);
      },
      openLink: (url) => shell.openExternal(url),
    },
    onStep: (event) => window?.webContents.send('doublepush:step', event),
  });

  ipcMain.handle('doublepush:call', (event, method: unknown, input: unknown) => {
    const frame = event.senderFrame;
    if (!frame || frame !== window?.webContents.mainFrame || !isOwnPage(frame.url))
      throw new Error('Refused.');
    return service.call(String(method), input);
  });

  const open = async (): Promise<void> => {
    window = new BrowserWindow({
      title: 'DoublePush',
      width: 1120,
      height: 780,
      minWidth: 720,
      minHeight: 520,
      show: false,
      backgroundColor: backgroundOf(await readSettings()),
      icon: file('./icon.png'),
      webPreferences: {
        preload: file('./preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        // It would download dictionaries.
        spellcheck: false,
        devTools: !app.isPackaged,
      },
    });
    window.once('ready-to-show', () => window?.show());
    window.on('close', (event) => {
      if (!service.busy || !window) return;
      event.preventDefault();
      void leaveSafely(window);
    });
    window.on('closed', () => {
      window = undefined;
    });
    await window.loadURL(`${ORIGIN}/`);
  };

  /** Leaving in the middle of an operation cancels it properly, once the user agreed. */
  const leaveSafely = async (current: BrowserWindow): Promise<void> => {
    const { response } = await dialog.showMessageBox(current, {
      type: 'question',
      message: await text('quit.title'),
      detail: await text('quit.text'),
      buttons: [await text('quit.wait'), await text('quit.leave')],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1) return;
    service.cancelAll();
    const deadline = Date.now() + 10_000;
    while (service.busy && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 100));
    current.destroy();
  };

  app.on('second-instance', show);
  app.on('window-all-closed', () => {
    app.quit();
  });
  await open();
}
