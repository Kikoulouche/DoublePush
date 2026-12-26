import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ProjectSummary, SideState, SideView } from '../../shared/contract';
import { quickMessage } from '../../shared/message';
import { settingsFor, type Column } from '../../shared/settings';
import { call } from '../api';
import { useApp, useLoad, useShortcut } from '../context';
import {
  Banner,
  Branch,
  Button,
  FailureBanner,
  Icon,
  Loading,
  PageTitle,
  Spinner,
  type IconName,
} from '../ui';
import { exactly, when } from '../ui/format';

const STATE_ICONS: Record<SideState, IconName> = {
  'up-to-date': 'check',
  'to-send': 'up',
  blocked: 'stop',
  failed: 'alert',
  behind: 'down',
  offline: 'offline',
};

/** The colour says which side, the icon and the words say how it is. */
export function SideStatus({
  side,
  view,
}: {
  side: 'private' | 'public';
  view: SideView | null;
}): ReactNode {
  const { t } = useApp();
  const color = side === 'private' ? 'text-private' : 'text-public';
  if (!view) return <span className="text-soft">{t('state.none')}</span>;
  const bad = view.state === 'blocked' || view.state === 'failed';
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span className={`inline-flex items-center gap-1.5 font-semibold ${color}`}>
        <Icon name={side === 'private' ? 'lock' : 'globe'} />
        {t(`common.${side}`)}
      </span>
      <span className={`inline-flex items-center gap-1.5 ${bad ? 'text-danger' : ''}`}>
        <Icon name={STATE_ICONS[view.state]} />
        {t(`state.${view.state}`)}
      </span>
    </span>
  );
}

type Sort = 'name' | 'lastSend' | 'changes';

const ORDERS: Record<Sort, (a: ProjectSummary, b: ProjectSummary) => number> = {
  name: (a, b) => a.name.localeCompare(b.name),
  lastSend: (a, b) => (b.lastSend ?? '').localeCompare(a.lastSend ?? ''),
  changes: (a, b) => b.changes - a.changes,
};

export function ProjectsPage(): ReactNode {
  const { t, go, start, settings, announce } = useApp();
  const field = useRef<HTMLInputElement>(null);
  const { data, failure, loading, reload, replace } = useLoad(() => call('projects.list'));
  const [text, setText] = useState('');
  const [sort, setSort] = useState<Sort>('name');
  const [checking, setChecking] = useState(false);
  const known = data !== undefined;

  // The list first, from this computer. Then the servers, which may be slow.
  useEffect(() => {
    if (!known) return undefined;
    let open = true;
    const check = async (projects: readonly ProjectSummary[]): Promise<void> => {
      setChecking(true);
      let current = projects;
      await Promise.all(
        projects.map(async ({ id }) => {
          const next = await call('project.check', { id });
          if (!open) return;
          current = current.map((project) => (project.id === id ? next : project));
          replace([...current]);
        }),
      ).catch(() => undefined);
      if (open) setChecking(false);
    };
    void check(data);
    return () => {
      open = false;
    };
    // Only once, when the list arrives: each answer replaces it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [known]);

  // Files change in other programs.
  useEffect(() => {
    addEventListener('focus', reload);
    return () => {
      removeEventListener('focus', reload);
    };
  }, [reload]);

  const sending = data?.some(({ busy }) => busy) ?? false;
  useEffect(() => {
    if (!sending) return undefined;
    const timer = setInterval(reload, 1500);
    return () => {
      clearInterval(timer);
    };
  }, [sending, reload]);

  const groups = useMemo(() => {
    const wanted = text.trim().toLowerCase();
    const found = (data ?? [])
      .filter((project) => `${project.name}\n${project.root}`.toLowerCase().includes(wanted))
      .sort(ORDERS[sort]);
    const names = [...new Set(found.map((project) => project.group))].sort((a, b) =>
      // Those without a group come last.
      a === '' ? 1 : b === '' ? -1 : a.localeCompare(b),
    );
    return names.map((name) => ({
      name,
      projects: found.filter((project) => project.group === name),
    }));
  }, [data, text, sort]);

  useShortcut('refresh', reload);
  useShortcut('search', () => field.current?.focus());

  /** Without opening the project: only where the user no longer asks for the preview. */
  const send = async (project: ProjectSummary): Promise<void> => {
    const { id, name } = project;
    const own = settingsFor(settings, id);
    const message = quickMessage(own, project, t('sending.quick.message'));
    replace((data ?? []).map((item) => (item.id === id ? { ...item, busy: true } : item)));
    let isGood = false;
    try {
      const result = await call('project.send', { id, message });
      const states = [result.private.status, result.public.status];
      isGood =
        result.commandFailure === null &&
        result.databaseFailure === null &&
        !states.some((status) => ['failed', 'blocked', 'behind'].includes(status));
    } catch {
      // Told below, and kept in the journal.
    }
    announce(t(isGood ? 'sending.quick.done' : 'sending.quick.problem', { name }));
    reload();
  };
  const isQuick = (project: ProjectSummary): boolean => !settingsFor(settings, project.id).preview;
  const { columns, projectsLayout } = settings;
  const cards = projectsLayout === 'cards';
  // Every row shares these columns, so that they line up.
  const extra = (data ?? []).some(isQuick) ? 1 : 0;
  const widths = columns.map((column) => (column === 'folder' ? 'minmax(8rem, auto)' : 'auto'));
  const template = ['minmax(8rem, 1fr)', ...widths, ...(extra ? ['auto'] : [])].join(' ');

  const titled = groups.some(({ name }) => name !== '');
  const add = (
    <div className="flex flex-wrap gap-3">
      <Button
        look="main"
        icon="plus"
        shortcut="add"
        onClick={() => {
          go({ page: 'add' });
        }}
      >
        {t('projects.add')}
      </Button>
      <Button
        icon="down"
        onClick={() => {
          go({ page: 'recover' });
        }}
      >
        {t('recover.title')}
      </Button>
    </div>
  );

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <PageTitle>{t('projects.title')}</PageTitle>
        {data && data.length > 0 && add}
      </header>
      {start.restored.length > 0 && (
        <Banner>
          <p>{t('projects.restored', { folders: start.restored.join(', ') })}</p>
        </Banner>
      )}
      <FailureBanner failure={failure} />
      {!data && loading && <Loading />}
      {data?.length === 0 && (
        <div className="space-y-4 rounded-card border border-line bg-surface px-8 py-10">
          <h2 className="text-[1.2rem]">{t('projects.empty.title')}</h2>
          <p className="max-w-[60ch] text-soft">{t('projects.empty.text')}</p>
          {add}
        </div>
      )}
      {data && data.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={field}
              type="search"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
              aria-label={t('projects.search')}
              placeholder={t('projects.search')}
              className="min-w-48 flex-1 rounded-dp border border-edge bg-surface px-3 py-2"
            />
            <label className="flex items-center gap-2">
              <span className="text-soft">{t('projects.sort')}</span>
              <select
                value={sort}
                onChange={(event) => {
                  setSort(event.target.value as Sort);
                }}
                className="rounded-dp border border-edge bg-surface px-3 py-2"
              >
                <option value="name">{t('projects.sort.name')}</option>
                <option value="lastSend">{t('projects.sort.lastSend')}</option>
                <option value="changes">{t('projects.sort.changes')}</option>
              </select>
            </label>
            {data.length > 1 && (
              <Button
                icon="up"
                onClick={() => {
                  go({ page: 'group' });
                }}
              >
                {t('group.title')}
              </Button>
            )}
            <Button icon="refresh" shortcut="refresh" busy={loading} onClick={reload}>
              {t('common.refresh')}
            </Button>
          </div>
          {groups.length === 0 && <p>{t('projects.noMatch', { text })}</p>}
          {groups.map((group) => (
            <section
              key={group.name}
              data-columns={columns.length + extra}
              className="@container space-y-3"
            >
              {titled && <h2 className="text-soft">{group.name || t('projects.ungrouped')}</h2>}
              <ul
                style={{ ['--row' as string]: template }}
                className={`grid gap-x-6 gap-y-3 ${cards ? '@min-[38rem]:grid-cols-2 @min-[60rem]:grid-cols-3' : 'grid-cols-[minmax(0,1fr)] lined:grid-cols-(--row)'}`}
              >
                {group.projects.map((project) => (
                  <ProjectRow
                    key={project.id}
                    project={project}
                    title={titled ? 'h3' : 'h2'}
                    cards={cards}
                    onSend={
                      isQuick(project)
                        ? () => {
                            void send(project);
                          }
                        : undefined
                    }
                  />
                ))}
              </ul>
            </section>
          ))}
          <p role="status" className="min-h-6 text-[0.93rem] text-soft">
            {checking && (
              <span className="inline-flex items-center gap-2">
                <Spinner />
                {t('projects.checking')}
              </span>
            )}
          </p>
        </>
      )}
    </>
  );
}

function ProjectRow({
  project,
  title: Title,
  cards,
  onSend,
}: {
  project: ProjectSummary;
  title: 'h2' | 'h3';
  cards: boolean;
  /** Sends it from here. undefined: the preview comes first. */
  onSend: (() => void) | undefined;
}): ReactNode {
  const { t, go, settings } = useApp();
  const { name, failure, busy, exposed } = project;
  const waiting =
    project.changes > 0 ||
    [project.private, project.public].some((side) => side?.state === 'to-send');
  // In cards, one line for each. In a list, one column for each when there is room.
  const place = cards
    ? 'flex flex-col items-start gap-2'
    : 'flex flex-wrap items-center gap-x-6 gap-y-1.5 lined:col-span-full lined:grid lined:grid-cols-subgrid';
  const wide = cards ? '' : 'w-full lined:col-span-full';
  return (
    <li
      className={`relative rounded-card border border-line bg-surface px-5 py-4 hover:border-edge ${place}`}
    >
      <Title className={`min-w-0 text-[1.07rem] ${cards ? '' : 'w-full lined:w-auto'}`}>
        <button
          type="button"
          aria-label={t('projects.open', { name })}
          onClick={() => {
            go({ page: 'project', id: project.id, name, tab: 'changes' });
          }}
          // The whole row opens the project.
          className="text-left font-semibold break-words after:absolute after:inset-0 after:rounded-card"
        >
          {name}
        </button>
      </Title>
      {failure ? (
        <p className={`flex items-center gap-2 text-danger ${cards ? '' : 'lined:col-[2/-1]'}`}>
          <Icon name="alert" />
          {t(`error.${failure.code}.what`)}
        </p>
      ) : (
        <>
          {settings.columns.map((column) => (
            <div
              key={column}
              className={`max-w-full ${column === 'folder' ? 'min-w-0' : 'whitespace-nowrap'}`}
            >
              <Detail column={column} project={project} />
            </div>
          ))}
          {onSend && (
            // Above the button that covers the row.
            <div className="relative z-10">
              {(waiting || busy) && (
                <Button
                  icon="up"
                  busy={busy}
                  aria-label={t('sending.quick', { name })}
                  onClick={onSend}
                >
                  {t('sending.quick.short')}
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {exposed && (
        <p className={`flex items-center gap-2 text-danger ${wide}`}>
          <Icon name="alert" />
          {t('exposed.title')}
        </p>
      )}
    </li>
  );
}

function Detail({ column, project }: { column: Column; project: ProjectSummary }): ReactNode {
  const { t, language } = useApp();
  const { lastSend, changes, busy } = project;
  switch (column) {
    case 'private':
    case 'public':
      return <SideStatus side={column} view={project[column]} />;
    case 'branch':
      return <Branch name={project.branch} />;
    case 'changes':
      return (
        <span className="text-soft">
          {busy
            ? t('projects.sending')
            : t(changes === 0 ? 'projects.changes.zero' : 'projects.changes', { count: changes })}
        </span>
      );
    case 'folder':
      return <span className="font-mono text-[0.87rem] break-all text-soft">{project.root}</span>;
    case 'lastSend':
      return (
        <span className="text-[0.93rem] text-soft">
          {lastSend === null ? (
            t('projects.neverSent')
          ) : (
            <time dateTime={lastSend} title={exactly(lastSend, language)}>
              {t('projects.lastSend', { when: when(lastSend, language) })}
            </time>
          )}
        </span>
      );
  }
}
