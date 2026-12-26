import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ProjectSummary, SideState, SideView } from '../../shared/contract';
import { call } from '../api';
import { useApp, useLoad } from '../context';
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
  const { t, go, start } = useApp();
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

  const titled = groups.some(({ name }) => name !== '');
  const add = (
    <div className="flex flex-wrap gap-3">
      <Button
        look="main"
        icon="plus"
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
        <div className="space-y-4 rounded-[12px] border border-line bg-surface px-8 py-10">
          <h2 className="text-[1.2rem]">{t('projects.empty.title')}</h2>
          <p className="max-w-[60ch] text-soft">{t('projects.empty.text')}</p>
          {add}
        </div>
      )}
      {data && data.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <input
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
            <Button icon="refresh" busy={loading} onClick={reload}>
              {t('common.refresh')}
            </Button>
          </div>
          {groups.length === 0 && <p>{t('projects.noMatch', { text })}</p>}
          {groups.map((group) => (
            <section key={group.name} className="space-y-3">
              {titled && <h2 className="text-soft">{group.name || t('projects.ungrouped')}</h2>}
              <ul className="space-y-3">
                {group.projects.map((project) => (
                  <ProjectRow key={project.id} project={project} title={titled ? 'h3' : 'h2'} />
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
}: {
  project: ProjectSummary;
  title: 'h2' | 'h3';
}): ReactNode {
  const { t, go, language } = useApp();
  const { name, branch, failure, changes, lastSend, busy, exposed } = project;
  return (
    <li className="relative rounded-[12px] border border-line bg-surface px-5 py-4 hover:border-edge">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Title className="min-w-0 text-[1.07rem]">
          <button
            type="button"
            aria-label={t('projects.open', { name })}
            onClick={() => {
              go({ page: 'project', id: project.id, name, tab: 'changes' });
            }}
            // The whole row opens the project.
            className="text-left font-semibold break-words after:absolute after:inset-0 after:rounded-[12px]"
          >
            {name}
          </button>
        </Title>
        <Branch name={branch} />
        <span className="ml-auto text-soft">
          {busy
            ? t('projects.sending')
            : t(changes === 0 ? 'projects.changes.zero' : 'projects.changes', { count: changes })}
        </span>
      </div>
      {failure ? (
        <p className="mt-2 flex items-center gap-2 text-danger">
          <Icon name="alert" />
          {t(`error.${failure.code}.what`)}
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-1">
          <SideStatus side="private" view={project.private} />
          <SideStatus side="public" view={project.public} />
          <span className="ml-auto text-[0.93rem] text-soft">
            {lastSend === null ? (
              t('projects.neverSent')
            ) : (
              <time dateTime={lastSend} title={exactly(lastSend, language)}>
                {t('projects.lastSend', { when: when(lastSend, language) })}
              </time>
            )}
          </span>
        </div>
      )}
      {exposed && (
        <p className="mt-2 flex items-center gap-2 text-danger">
          <Icon name="alert" />
          {t('exposed.title')}
        </p>
      )}
    </li>
  );
}
