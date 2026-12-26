import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import symbolDark from '../../../charte/logo/logo-horizontal-fond-sombre.svg';
import symbolLight from '../../../charte/logo/logo-horizontal-fond-clair.svg';
import { translate } from '../../i18n';
import type { Failure, Settings, StartInfo } from '../shared/contract';
import { call, failureOf } from './api';
import { Context, type AppContext, type Route } from './context';
import { AddProject, ConnectPublic } from './pages/add';
import { JournalPage } from './pages/journal';
import { ProjectPage } from './pages/project';
import { ProjectsPage } from './pages/projects';
import { RecoverProject } from './pages/recover';
import { SettingsPage } from './pages/settings';
import { Welcome } from './pages/welcome';
import { Icon, type IconName } from './ui';

type ThemeName = Exclude<Settings['theme'], 'system'>;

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

function useTheme(theme: Settings['theme']): ThemeName {
  const dark = useMedia('(prefers-color-scheme: dark)');
  const contrast = useMedia('(prefers-contrast: more)');
  if (theme !== 'system') return theme;
  if (contrast) return 'contraste';
  return dark ? 'petrole' : 'brume';
}

/** The start failed: nothing is known yet, not even the language. */
function StartFailure({ failure }: { failure: Failure }): ReactNode {
  const language = navigator.language.startsWith('fr') ? 'fr' : 'en';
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
  const theme = useTheme(settings.theme);
  const language = settings.language === 'system' ? start.systemLanguage : settings.language;

  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
    document.documentElement.dataset['textSize'] = settings.textSize;
    document.documentElement.lang = language;
  }, [theme, settings.textSize, language]);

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
        onSettings({ ...settings, ...change });
        try {
          onSettings(await call('app.settings', change));
        } catch (error) {
          onSettings(settings);
          throw error;
        }
      },
      announce: (text) => {
        setMessage(({ turn }) => ({ text, turn: turn + 1 }));
      },
    }),
    [start, settings, language, onSettings],
  );
  const { t } = context;

  if (!settings.welcomed)
    return (
      <Context value={context}>
        <Welcome theme={theme} onCheckGit={onRestart} onEnd={go} />
      </Context>
    );

  const links: { route: Route; icon: IconName; label: string; pages: Route['page'][] }[] = [
    {
      route: { page: 'projects' },
      icon: 'projects',
      label: t('nav.projects'),
      pages: ['projects', 'add', 'recover', 'project', 'connect'],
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
      <div className="flex h-screen">
        <nav
          aria-label={t('nav.main')}
          className="flex w-52 flex-none flex-col gap-1 overflow-y-auto border-r border-line bg-surface px-3 py-5"
        >
          <Logo theme={theme} className="mb-6 ml-2 h-7 w-fit" />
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

export function Logo({ theme, className }: { theme: ThemeName; className: string }): ReactNode {
  return (
    <img
      src={theme === 'brume' ? symbolLight : symbolDark}
      alt="DoublePush"
      className={className}
    />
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
      return <SettingsPage />;
  }
}
