import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import symbolDark from '../../../charte/logo/logo-horizontal-fond-sombre.svg';
import symbolLight from '../../../charte/logo/logo-horizontal-fond-clair.svg';
import { closestLanguage, translate } from '../../i18n';
import type { Failure, StartInfo } from '../shared/contract';
import type { Settings, ThemeFile } from '../shared/schema';
import { combination, SHORTCUT_ACTIONS, type ShortcutAction } from '../shared/shortcuts';
import { BUILT_IN, COLORS, themeOf, type BuiltIn } from '../shared/theme';
import { call, failureOf } from './api';
import { Context, useApp, type AppContext, type Route } from './context';
import { AddProject, ConnectPublic } from './pages/add';
import { GroupSend } from './pages/groupSend';
import { JournalPage } from './pages/journal';
import { ProjectPage } from './pages/project';
import { ProjectsPage } from './pages/projects';
import { RecoverProject } from './pages/recover';
import { SettingsPage } from './pages/settings';
import { useUpdates } from './pages/updates';
import { Welcome } from './pages/welcome';
import { Icon, type IconName } from './ui';

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = (): void => {
      setMatches(media.matches);
    };
    media.addEventListener('change', update);
    return () => {
      media.removeEventListener('change', update);
    };
  }, [query]);
  return matches;
}

function useSystemTheme(): BuiltIn {
  const dark = useMedia('(prefers-color-scheme: dark)');
  const contrast = useMedia('(prefers-contrast: more)');
  if (contrast) return 'contraste';
  return dark ? 'petrole' : 'brume';
}

/** Built-in themes come from the style sheet of the brand. The others are put over one of them. */
function showTheme(theme: ThemeFile, choice: string): void {
  const { style, dataset } = document.documentElement;
  const known = BUILT_IN.find((name) => name === choice);
  dataset['theme'] = known ?? (theme.mode === 'clair' ? 'brume' : 'petrole');
  for (const name of COLORS)
    if (known) style.removeProperty(`--dp-${name}`);
    else style.setProperty(`--dp-${name}`, theme.couleurs[name]);
}

/** Runs what the open page gave to each shortcut. */
function useShortcuts(
  shortcuts: Settings['shortcuts'],
  bindings: ReadonlyMap<ShortcutAction, () => void>,
): void {
  useEffect(() => {
    const press = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return;
      // A question is being asked: nothing else can happen.
      if (document.querySelector('dialog[open]')) return;
      const keys = combination(event);
      const action = SHORTCUT_ACTIONS.find((item) => keys !== '' && shortcuts[item] === keys);
      const run = action && bindings.get(action);
      if (!run) return;
      event.preventDefault();
      run();
    };
    addEventListener('keydown', press);
    return () => {
      removeEventListener('keydown', press);
    };
  }, [shortcuts, bindings]);
}

/** The start failed: nothing is known yet, not even the language. */
function StartFailure({ failure }: { failure: Failure }): ReactNode {
  const language = closestLanguage(navigator.language);
  return (
    <main className="mx-auto max-w-xl space-y-3 p-12" role="alert">
      <h1 className="text-[1.6rem]">{translate(language, `error.${failure.code}.what`)}</h1>
      <p>{translate(language, `error.${failure.code}.do`)}</p>
      <p className="font-mono break-words text-soft select-text">{failure.message}</p>
    </main>
  );
}

export function App(): ReactNode {
  const [start, setStart] = useState<StartInfo>();
  const [settings, setSettings] = useState<Settings>();
  const [failure, setFailure] = useState<Failure>();

  const load = useCallback(async () => {
    try {
      const info = await call('app.start');
      setStart(info);
      setSettings(info.settings);
    } catch (error) {
      setFailure(failureOf(error));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (failure) return <StartFailure failure={failure} />;
  if (!start || !settings) return null;
  return <Shell start={start} settings={settings} onSettings={setSettings} onRestart={load} />;
}

function Shell({
  start,
  settings,
  onSettings,
  onRestart,
}: {
  start: StartInfo;
  settings: Settings;
  onSettings: (settings: Settings) => void;
  onRestart: () => Promise<void>;
}): ReactNode {
  const [route, go] = useState<Route>({ page: 'projects' });
  const [message, setMessage] = useState({ text: '', turn: 0 });
  const [draft, tryTheme] = useState<ThemeFile | null>(null);
  const [bindings] = useState(() => new Map<ShortcutAction, () => void>());
  const system = useSystemTheme();
  const { theme: chosen, customThemes, font, textSize, density, corners, motion } = settings;
  const theme = useMemo(
    () => draft ?? themeOf(chosen, system, customThemes),
    [draft, chosen, system, customThemes],
  );
  const language = settings.language === 'system' ? start.systemLanguage : settings.language;

  useEffect(() => {
    // A custom theme that is gone gives the one of the system.
    const isGone = !BUILT_IN.some((name) => name === chosen) && !('id' in theme);
    showTheme(theme, draft ? '' : isGone ? system : chosen);
  }, [theme, draft, chosen, system]);
  useEffect(() => {
    const root = document.documentElement;
    Object.assign(root.dataset, { textSize, font, density, corners, motion });
    root.lang = language;
  }, [textSize, font, density, corners, motion, language]);

  useEffect(() => {
    const pages = { projects: 'projects', journal: 'journal', settings: 'settings', add: 'add' };
    for (const [action, page] of Object.entries(pages))
      bindings.set(action as ShortcutAction, () => {
        go({ page } as Route);
      });
  }, [bindings]);
  useShortcuts(settings.shortcuts, bindings);
  useEffect(
    () =>
      window.doublepush.onOpen(({ id, name }) => {
        // What is being decided in a question must not vanish.
        if (document.querySelector('dialog[open]')) return;
        go({ page: 'project', id, name, tab: 'changes' });
      }),
    [],
  );

  useEffect(() => {
    if (message.text === '') return undefined;
    const timer = setTimeout(() => {
      setMessage(({ turn }) => ({ text: '', turn }));
    }, 5000);
    return () => {
      clearTimeout(timer);
    };
  }, [message]);

  const context = useMemo<AppContext>(
    () => ({
      start,
      settings,
      language,
      advanced: settings.mode === 'advanced',
      t: (key, values) => translate(language, key, values),
      go,
      save: async (change) => {
        // Shown at once: a choice must not wait for the disk.
        onSettings({ ...settings, ...change } as Settings);
        try {
          onSettings(await call('app.settings', change));
        } catch (error) {
          onSettings(settings);
          throw error;
        }
      },
      adopt: onSettings,
      tryTheme,
      bindings,
      announce: (text) => {
        setMessage(({ turn }) => ({ text, turn: turn + 1 }));
      },
    }),
    [start, settings, language, onSettings, bindings],
  );
  const { t } = context;

  if (!settings.welcomed)
    return (
      <Context value={context}>
        <Welcome mode={theme.mode} onCheckGit={onRestart} onEnd={go} />
      </Context>
    );

  const links: { route: Route; icon: IconName; label: string; pages: Route['page'][] }[] = [
    {
      route: { page: 'projects' },
      icon: 'projects',
      label: t('nav.projects'),
      pages: ['projects', 'add', 'recover', 'group', 'project', 'connect'],
    },
    { route: { page: 'journal' }, icon: 'journal', label: t('nav.journal'), pages: ['journal'] },
    {
      route: { page: 'settings' },
      icon: 'settings',
      label: t('nav.settings'),
      pages: ['settings'],
    },
  ];

  return (
    <Context value={context}>
      <div className={`flex h-screen ${settings.sidebar === 'right' ? 'flex-row-reverse' : ''}`}>
        <nav
          aria-label={t('nav.main')}
          className={`flex w-52 flex-none flex-col gap-1 overflow-y-auto border-line bg-surface px-3 py-5 ${settings.sidebar === 'right' ? 'border-l' : 'border-r'}`}
        >
          <Logo mode={theme.mode} className="mb-6 ml-2 h-7 w-fit" />
          {links.map((link) => {
            const current = link.pages.includes(route.page);
            return (
              <button
                key={link.route.page}
                type="button"
                aria-current={current ? 'page' : undefined}
                onClick={() => {
                  go(link.route);
                }}
                className={`flex items-center gap-3 rounded-dp px-3 py-2 text-left font-semibold ${current ? 'bg-raised text-ink' : 'text-soft hover:text-ink'}`}
              >
                <Icon name={link.icon} />
                {link.label}
              </button>
            );
          })}
          <NewVersion />
        </nav>
        <main className="relative min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-5xl space-y-6 px-8 py-7">
            <Page route={route} />
          </div>
        </main>
      </div>
      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-6 text-center">
        {message.text !== '' && (
          <span className="inline-block max-w-xl rounded-dp border border-edge bg-raised px-4 py-2">
            {message.text}
          </span>
        )}
      </div>
    </Context>
  );
}

/** Discreet, and always in the same place, until the user deals with it or ignores it. */
function NewVersion(): ReactNode {
  const { t, go } = useApp();
  const found = useUpdates().view?.found;
  if (!found || found.ignored) return null;
  return (
    <button
      type="button"
      onClick={() => {
        go({ page: 'settings', section: 'updates' });
      }}
      className="mt-auto rounded-dp border border-edge bg-raised px-3 py-2 text-left text-ink"
    >
      <span className="block text-[0.93rem] text-soft">{t('updates.title')}</span>
      <span className="font-semibold">{t('updates.nav', { version: found.version })}</span>
    </button>
  );
}

export function Logo({
  mode,
  className,
}: {
  mode: ThemeFile['mode'];
  className: string;
}): ReactNode {
  return (
    <img src={mode === 'clair' ? symbolLight : symbolDark} alt="DoublePush" className={className} />
  );
}

/** The key starts each page afresh, and gives the focus to its title. */
function Page({ route }: { route: Route }): ReactNode {
  switch (route.page) {
    case 'projects':
      return <ProjectsPage />;
    case 'add':
      return <AddProject />;
    case 'recover':
      return <RecoverProject />;
    case 'group':
      return <GroupSend />;
    case 'project':
      return (
        <ProjectPage
          key={route.id}
          id={route.id}
          name={route.name}
          tab={route.tab}
          recovered={route.recovered ?? false}
        />
      );
    case 'connect':
      return <ConnectPublic key={route.id} id={route.id} name={route.name} />;
    case 'journal':
      return <JournalPage />;
    case 'settings':
      return <SettingsPage key={route.section} first={route.section} />;
  }
}
