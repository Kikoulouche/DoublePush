import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ProjectSummary, SendOutcome } from '../../shared/contract';
import { asConventional, quickMessage } from '../../shared/message';
import { settingsFor } from '../../shared/settings';
import { call, failureOf } from '../api';
import { useApp, useLoad } from '../context';
import {
  Button,
  Choice,
  FailureBanner,
  Field,
  Icon,
  Loading,
  LongList,
  PageTitle,
  Spinner,
} from '../ui';
import { SideStatus } from './projects';

type Progress = 'waiting' | 'sending' | 'sent' | 'problem' | 'stopped';

const isWaiting = ({ failure, busy, changes, ...sides }: ProjectSummary): boolean =>
  failure === null &&
  !busy &&
  (changes > 0 || [sides.private, sides.public].some((side) => side?.state === 'to-send'));

const isGood = ({ private: home, public: site, ...rest }: SendOutcome): boolean =>
  rest.commandFailure === null &&
  rest.databaseFailure === null &&
  ![home, site].some(({ status }) => ['failed', 'blocked', 'behind'].includes(status));

/** Several projects, one after the other. Each keeps its own checks and its own settings. */
export function GroupSend(): ReactNode {
  const { t, go, settings } = useApp();
  const { data, failure, reload } = useLoad(() => call('projects.list'));
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState<ReadonlyMap<string, Progress>>();
  const [reasons, setReasons] = useState<ReadonlyMap<string, string>>(new Map());
  const [running, setRunning] = useState(false);
  const stopped = useRef(false);
  const current = useRef<string>(undefined);
  // Leaving the page stops before the next project. The one being sent goes to its end.
  useEffect(
    () => () => {
      stopped.current = true;
    },
    [],
  );

  const waiting = (data ?? [])
    .filter((project) => isWaiting(project) || progress?.has(project.id) === true)
    .sort((a, b) => a.name.localeCompare(b.name));
  // Those that were just sent stay in the list, with their result.
  const chosen = waiting.filter((project) => isWaiting(project) && !left.has(project.id));

  const send = async (projects: readonly ProjectSummary[]): Promise<void> => {
    stopped.current = false;
    setRunning(true);
    setReasons(new Map());
    const states = new Map<string, Progress>(projects.map(({ id }) => [id, 'waiting']));
    const mark = (id: string, state: Progress): void => {
      states.set(id, state);
      setProgress(new Map(states));
    };
    setProgress(new Map(states));
    // Read through a function: it changes while a project is being sent.
    const isStopped = (): boolean => stopped.current;
    for (const project of projects) {
      const { id } = project;
      if (isStopped()) {
        mark(id, 'stopped');
        continue;
      }
      current.current = id;
      mark(id, 'sending');
      const own = settingsFor(settings, id);
      const text = message.trim();
      const full =
        text === ''
          ? quickMessage(own, project, t('sending.quick.message'))
          : asConventional(own, text);
      try {
        const outcome = await call('project.send', { id, message: full });
        mark(id, isGood(outcome) ? 'sent' : 'problem');
        const reason = [outcome.databaseFailure, outcome.public.failure, outcome.private.failure];
        const found = reason.find((item) => item !== null);
        if (found) setReasons((known) => new Map(known).set(id, t(`error.${found.code}.what`)));
        else if (outcome.public.status === 'blocked')
          setReasons((known) => new Map(known).set(id, t('blocked.title')));
      } catch (error) {
        mark(id, 'problem');
        const { code } = failureOf(error);
        setReasons((known) => new Map(known).set(id, t(`error.${code}.what`)));
      }
    }
    current.current = undefined;
    setRunning(false);
    reload();
  };

  return (
    <>
      <Button
        look="quiet"
        icon="back"
        disabled={running}
        onClick={() => {
          go({ page: 'projects' });
        }}
      >
        {t('project.back')}
      </Button>
      <PageTitle>{t('group.title')}</PageTitle>
      <p className="max-w-[65ch] text-soft">{t('group.text')}</p>
      <FailureBanner failure={failure} />
      {!data && !failure && <Loading />}
      {data && waiting.length === 0 && <p>{t('group.nothing')}</p>}
      {waiting.length > 0 && (
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            void send(chosen);
          }}
        >
          <ul className="divide-y divide-line rounded-card border border-line bg-surface px-5">
            {waiting.map((project) => {
              const { id, name, changes } = project;
              const state = progress?.get(id);
              return (
                <li key={id} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                    {running || !isWaiting(project) ? (
                      <span className="font-semibold break-words">{name}</span>
                    ) : (
                      <Choice
                        type="checkbox"
                        checked={!left.has(id)}
                        onChange={(checked) => {
                          const next = new Set(left);
                          if (checked) next.delete(id);
                          else next.add(id);
                          setLeft(next);
                        }}
                        label={<span className="font-semibold">{name}</span>}
                      />
                    )}
                    <span className="text-soft">
                      {t(changes === 0 ? 'projects.changes.zero' : 'projects.changes', {
                        count: changes,
                      })}
                    </span>
                    <span className="ml-auto flex flex-wrap gap-x-6">
                      {state ? (
                        <State state={state} />
                      ) : (
                        <>
                          <SideStatus side="private" view={project.private} />
                          <SideStatus side="public" view={project.public} />
                        </>
                      )}
                    </span>
                  </div>
                  {reasons.has(id) && (
                    <p className="flex flex-wrap items-center gap-3 text-danger">
                      {reasons.get(id)}
                      <Button
                        aria-label={`${t('group.open')} : ${name}`}
                        disabled={running}
                        onClick={() => {
                          go({ page: 'project', id, name, tab: 'changes' });
                        }}
                      >
                        {t('group.open')}
                      </Button>
                    </p>
                  )}
                  {!state && <Preview project={project} />}
                </li>
              );
            })}
          </ul>
          <Field label={t('group.message')} help={t('group.message.help')}>
            {(props) => (
              <textarea
                {...props}
                rows={2}
                disabled={running}
                value={message}
                onChange={(event) => {
                  setMessage(event.target.value);
                }}
              />
            )}
          </Field>
          <div className="flex flex-wrap gap-3">
            <Button
              look="main"
              type="submit"
              icon="up"
              busy={running}
              disabled={chosen.length === 0}
            >
              {t('group.send', { count: chosen.length })}
            </Button>
            {running && (
              <Button
                onClick={() => {
                  stopped.current = true;
                  if (current.current !== undefined)
                    void call('project.cancel', { id: current.current });
                }}
              >
                {t('group.stop')}
              </Button>
            )}
          </div>
        </form>
      )}
      <p role="status" className="sr-only">
        {progress && !running && t('group.done')}
      </p>
    </>
  );
}

function State({ state }: { state: Progress }): ReactNode {
  const { t } = useApp();
  return (
    <span className={`inline-flex items-center gap-2 ${state === 'problem' ? 'text-danger' : ''}`}>
      {state === 'sending' && <Spinner />}
      {state === 'sent' && <Icon name="check" className="text-success" />}
      {state === 'problem' && <Icon name="alert" />}
      {t(`group.state.${state}`)}
    </span>
  );
}

/** What leaves, for each side. Read only when it is asked for. */
function Preview({ project }: { project: ProjectSummary }): ReactNode {
  const { t } = useApp();
  const [open, setOpen] = useState(false);
  return (
    <details
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary className="w-fit text-soft">
        {t('group.preview')}
        <span className="sr-only"> : {project.name}</span>
      </summary>
      {open && <Files id={project.id} />}
    </details>
  );
}

function Files({ id }: { id: string }): ReactNode {
  const { t } = useApp();
  const { data, failure } = useLoad(() => call('project.open', { id }));
  if (failure) return <FailureBanner failure={failure} />;
  if (!data) return <Loading />;
  return (
    <div className="mt-3 grid gap-4 min-[860px]:grid-cols-2">
      {(['private', 'public'] as const).map((side) => {
        const files = data.preview[side];
        if (files === null) return null;
        return (
          <div key={side} className="min-w-0 space-y-2">
            <p className={`font-semibold ${side === 'private' ? 'text-private' : 'text-public'}`}>
              {t(`side.${side}`)}
            </p>
            {files.length === 0 && <p className="text-soft">{t(`changes.nothing.${side}`)}</p>}
            <LongList items={files} step={50} className="space-y-1">
              {(file) => (
                <li key={file.path} className="font-mono text-[0.87rem] break-all">
                  {file.path}
                </li>
              )}
            </LongList>
          </div>
        );
      })}
    </div>
  );
}
