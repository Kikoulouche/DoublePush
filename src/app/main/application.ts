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
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translate, type Language, type TextKey } from '../../i18n';
import { AT_LOGIN, isAutostarted, setAutostart } from '../../platform/autostart';
import type { Installation } from '../../platform/installation';
import { hasNotificationArea } from '../../platform/notificationArea';
import { configDirectory, dataDirectory } from '../../platform/paths';
import { openProgram } from '../../platform/tools';
import type { ProjectSummary } from '../shared/contract';
import type { Settings } from '../shared/schema';
import { DEFAULTS } from '../shared/settings';
import { themeOf } from '../shared/theme';
import { openSecretStore } from './keyring';
import { isOwnPage, ORIGIN, SCHEME, servePage } from './pages';
import { Service } from './service';
import { SettingsFile } from './settings';
import { TrayIcon, type TrayActions } from './tray';
import { UPDATE_SOURCE } from './updateSource';
import { keepBeforeUpgrade } from './upgrade';

const file = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
const MAXIMUM_CERTIFICATE = 65_536;
const MAXIMUM_DOCUMENT = 1_000_000;
/** How often the servers are asked whether they are ahead, and reminders are looked at. */
const WATCH = 30 * 60_000;
/** How often a new version of DoublePush is looked for. */
const UPDATES = 12 * 3_600_000;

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

/** Whether the system starts the application by itself. Asked to it: it may have changed there. */
const startsAtLogin = async (options: Electron.LoginItemSettingsOptions): Promise<boolean> =>
  process.platform === 'win32'
    ? app.getLoginItemSettings(options).openAtLogin
    : isAutostarted(path.dirname(configDirectory()));

/** At the start of the session, the desktop may not be ready to show an icon. */
async function waitForNotificationArea(): Promise<boolean> {
  for (let turn = 0; turn < 10; turn += 1) {
    if (await hasNotificationArea()) return true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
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

export async function startApplication({ kind, executable }: Installation): Promise<void> {
  closeSession();
  Menu.setApplicationMenu(null);
  const own = app.isPackaged ? [] : [app.getAppPath()];
  const directories = { configDirectory: configDirectory(), dataDirectory: dataDirectory() };
  // It will be tried again: not being able to copy must not keep anyone from sending.
  await keepBeforeUpgrade({ ...directories, version: app.getVersion() }).catch(() => undefined);
  const settingsFile = new SettingsFile(configDirectory());
  const readSettings = (): Promise<Settings> => settingsFile.read().catch(() => DEFAULTS);
  const text = async (key: TextKey): Promise<string> => {
    const { language } = await readSettings();
    return translate(language === 'system' ? systemLanguage() : language, key);
  };

  const { store, tokens } = await openSecretStore(configDirectory(), safeStorage);
  let window: BrowserWindow | undefined;
  let quitting = false;
  let restarting = false;
  let installing = false;

  const choose = async (options: Electron.OpenDialogOptions): Promise<string | undefined> => {
    const { canceled, filePaths } = await (window
      ? dialog.showOpenDialog(window, options)
      : dialog.showOpenDialog(options));
    return canceled ? undefined : filePaths[0];
  };

  const show = async (): Promise<void> => {
    if (!window) {
      await open();
      return;
    }
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };

  /** Shows the page of a project, once the interface is there. */
  const showProject = async ({ id, name }: { id: string; name: string }): Promise<void> => {
    await show();
    window?.webContents.send('doublepush:open', { id, name });
  };

  const service = new Service({
    ...directories,
    secrets: store,
    tokens,
    runner: { command: executable, args: [...own, '--pre-push-check'] },
    credentialHelper: { command: executable, args: [...own, '--credential-relay'] },
    version: app.getVersion(),
    installation: { kind, executable },
    updates: UPDATE_SOURCE,
    onUpdate: (view) => window?.webContents.send('doublepush:update', view),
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
      chooseFiles: async (start) => {
        const options: Electron.OpenDialogOptions = {
          title: await text('dialog.assets'),
          defaultPath: start,
          properties: ['openFile', 'multiSelections'],
        };
        const { canceled, filePaths } = await (window
          ? dialog.showOpenDialog(window, options)
          : dialog.showOpenDialog(options));
        return canceled ? [] : filePaths;
      },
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
      notify: (title, body, project) => {
        if (!Notification.isSupported()) return false;
        const notification = new Notification({ title, body, icon: file('./icon.png') });
        notification.on('click', () => {
          void (project ? showProject(project) : show());
        });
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
      restart: () => {
        restarting = true;
        quitting = true;
        // Once the page has its answer.
        setTimeout(() => {
          app.quit();
        }, 100);
      },
    },
    onStep: (event) => window?.webContents.send('doublepush:step', event),
    onProjects: (projects) => {
      known = projects;
      void refreshTray();
    },
  });

  // --- Near the clock -------------------------------------------------------------------------

  let known: readonly ProjectSummary[] = [];
  let tray: TrayIcon | undefined;
  /** Closing the window hides it: what the user chose, where an icon can bring it back. */
  let hides = false;
  const loginCommand = [...own, AT_LOGIN];
  const loginItem = { path: executable, args: loginCommand };

  const refreshTray = async (): Promise<void> => {
    if (!tray) return;
    const { language } = await readSettings();
    const spoken = language === 'system' ? systemLanguage() : language;
    const actions: TrayActions = {
      text: (key) => translate(spoken, key),
      show: () => void show(),
      open: (project) => void showProject(project),
      send: (project) => {
        void service.quickSend(project.id).then((sent) => {
          if (!sent) return showProject(project);
          return undefined;
        });
      },
      quit: () => void quit(),
    };
    tray.update(known, actions);
  };

  const adoptSettings = async (): Promise<void> => {
    const settings = await readSettings();
    if (settings.tray && !tray) tray = new TrayIcon(file('./tray'), () => void show());
    else if (!settings.tray && tray) {
      tray.remove();
      tray = undefined;
    }
    hides = settings.closeToTray && settings.tray && (await hasNotificationArea());
    await refreshTray();
    if (settings.launchAtLogin === (await startsAtLogin(loginItem))) return;
    if (process.platform === 'win32')
      app.setLoginItemSettings({ ...loginItem, openAtLogin: settings.launchAtLogin });
    else
      await setAutostart(
        path.dirname(configDirectory()),
        settings.launchAtLogin ? [executable, ...loginCommand] : null,
      );
  };

  /** Makes the system follow the settings. One change after the other. */
  let following = Promise.resolve();
  const followSettings = (): Promise<void> =>
    (following = following.then(adoptSettings).catch(() => undefined));

  const quit = async (): Promise<void> => {
    if (service.busy && !(await confirmLeaving())) return;
    quitting = true;
    app.quit();
  };

  ipcMain.handle('doublepush:call', (event, method: unknown, input: unknown) => {
    const frame = event.senderFrame;
    if (!frame || frame !== window?.webContents.mainFrame || !isOwnPage(frame.url))
      throw new Error('Refused.');
    const answer = service.call(String(method), input);
    // Settings are only ever changed by these methods.
    if (/^(app|profile)\./.test(String(method))) void answer.then(followSettings);
    return answer;
  });

  const open = async (minimized = false): Promise<void> => {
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
    window.once('ready-to-show', () => {
      if (minimized) window?.minimize();
      else window?.show();
    });
    window.on('close', (event) => {
      if (quitting || !window) return;
      if (hides && tray) {
        event.preventDefault();
        window.hide();
      } else if (service.busy) {
        event.preventDefault();
        void quit();
      }
    });
    window.on('closed', () => {
      window = undefined;
    });
    await window.loadURL(`${ORIGIN}/`);
  };

  /** Leaving in the middle of an operation cancels it properly, once the user agreed. */
  const confirmLeaving = async (): Promise<boolean> => {
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      message: await text('quit.title'),
      detail: await text('quit.text'),
      buttons: [await text('quit.wait'), await text('quit.leave')],
      defaultId: 0,
      cancelId: 0,
    };
    const { response } = await (window?.isVisible()
      ? dialog.showMessageBox(window, options)
      : dialog.showMessageBox(options));
    if (response !== 1) return false;
    service.cancelAll();
    const deadline = Date.now() + 10_000;
    while (service.busy && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 100));
    return true;
  };

  app.on('second-instance', () => void show());
  // The end of the session, for instance: nothing must hold it back.
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
  // Everything is closed: the only moment when a version that waits takes the place of this one.
  app.on('will-quit', (event) => {
    if (installing || service.busy || !service.updater.isReady) return;
    event.preventDefault();
    installing = true;
    void service.updater.install(restarting).then(async (startsByItself) => {
      if (restarting && !startsByItself) {
        app.releaseSingleInstanceLock();
        await openProgram({ file: executable, args: own }, { cwd: homedir() }).catch(
          () => undefined,
        );
      }
      app.exit(0);
    });
  });

  const settings = await readSettings();
  // Turned off in the settings of the system: ours must say so.
  if (settings.launchAtLogin && !(await startsAtLogin(loginItem)))
    await settingsFile.change((current) => ({ ...current, launchAtLogin: false }));
  await followSettings();
  const atLogin = process.argv.includes(AT_LOGIN);
  if (!atLogin) await open();
  else if (settings.tray && (await waitForNotificationArea())) await followSettings();
  // Without any icon to come back from, the window stays within reach.
  else if (!window) await open(true);

  const watch = (): void => {
    void service.watch().catch(() => undefined);
  };
  setTimeout(watch, atLogin ? 20_000 : WATCH / 6);
  setInterval(watch, WATCH);

  const lookForUpdates = (): void => {
    void service.updater.check(false).catch(() => undefined);
  };
  setTimeout(lookForUpdates, atLogin ? 60_000 : 10_000);
  setInterval(lookForUpdates, UPDATES);
}
