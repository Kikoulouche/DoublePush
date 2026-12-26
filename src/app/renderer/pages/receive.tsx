import { useState, type ReactNode } from 'react';
import type { Conflict, EnvKey } from '../../../core/sync/receive';
import type { Installer } from '../../../core/projects/dependencies';
import type { Trap } from '../../../core/projects/portability';
import type { Decision, ProjectDetails, ReceiveOutcome, Versions } from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import {
  Banner,
  Button,
  Choice,
  Choices,
  Commands,
  Dialog,
  FailureBanner,
  Icon,
  LongList,
  TechnicalDetails,
} from '../ui';

const FileName = ({ name }: { name: string }): ReactNode => (
  <span className="font-mono text-[0.93rem] break-all">{name}</span>
);

const names = (files: readonly string[]): ReactNode => (
  <LongList items={files} step={20} className="space-y-1">
    {(file) => (
      <li key={file}>
        <FileName name={file} />
      </li>
    )}
  </LongList>
);

/** The other machine sent something: it comes first. */
export function Behind({ onReceive }: { onReceive: () => void }): ReactNode {
  const { t } = useApp();
  return (
    <Banner
      title={t('behind.title')}
      actions={
        <Button look="main" icon="down" onClick={onReceive}>
          {t('changes.receive')}
        </Button>
      }
    >
      <p>{t('behind.text')}</p>
    </Banner>
  );
}

// --- Conflicts ----------------------------------------------------------------------------------

type Decisions = Readonly<Record<string, Decision>>;

const isDecided = (conflict: Conflict, decision: Decision | undefined): boolean =>
  decision !== undefined &&
  (decision.choice !== 'keys' ||
    conflict.keys.every(({ key }) => decision.keys[key] !== undefined));

export function Conflicts({
  id,
  conflicts,
  onDecided,
  onLeave,
}: {
  id: string;
  conflicts: readonly Conflict[];
  onDecided: (decisions: Decisions) => void;
  onLeave: () => void;
}): ReactNode {
  const { t } = useApp();
  const [decisions, setDecisions] = useState<Decisions>({});
  const leaving = useAction();
  const left = conflicts.filter((conflict) => !isDecided(conflict, decisions[conflict.id])).length;
  return (
    <section
      aria-label={t('conflict.title', { count: conflicts.length })}
      className="space-y-5 rounded-box border border-edge bg-surface p-5"
    >
      <div className="space-y-2">
        <h2>{t('conflict.title', { count: conflicts.length })}</h2>
        <p className="max-w-[65ch]">{t('conflict.text')}</p>
      </div>
      <ul className="space-y-5">
        {conflicts.map((conflict) => (
          <li key={conflict.id} className="space-y-4 border-t border-line pt-5">
            <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <FileName name={conflict.path} />
              <span
                className={`inline-flex items-center gap-1.5 ${conflict.private ? 'text-private' : 'text-public'}`}
              >
                <Icon name={conflict.private ? 'lock' : 'globe'} />
                {t(conflict.private ? 'conflict.isPrivate' : 'conflict.isPublic')}
              </span>
            </h3>
            {conflict.kind === 'env' ? (
              <EnvConflict
                id={id}
                conflict={conflict}
                decision={decisions[conflict.id]}
                onDecision={(decision) => {
                  setDecisions((former) => ({ ...former, [conflict.id]: decision }));
                }}
              />
            ) : (
              <FileConflict
                id={id}
                conflict={conflict}
                decision={decisions[conflict.id]}
                onDecision={(decision) => {
                  setDecisions((former) => ({ ...former, [conflict.id]: decision }));
                }}
              />
            )}
          </li>
        ))}
      </ul>
      <FailureBanner failure={leaving.failure} />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          look="main"
          disabled={left > 0}
          onClick={() => {
            onDecided(decisions);
          }}
        >
          {t('conflict.apply')}
        </Button>
        <Button
          busy={leaving.busy}
          onClick={() => {
            leaving.run(async () => {
              await call('project.leaveConflicts', { id });
              onLeave();
            });
          }}
        >
          {t('conflict.later')}
        </Button>
        <p role="status" className="text-soft">
          {left > 0 && t('conflict.left', { count: left })}
        </p>
      </div>
    </section>
  );
}

interface ConflictProps {
  id: string;
  conflict: Conflict;
  decision: Decision | undefined;
  onDecision: (decision: Decision) => void;
}

function FileConflict({ id, conflict, decision, onDecision }: ConflictProps): ReactNode {
  const { t, settings } = useApp();
  const { kind } = conflict;
  const [texts, setTexts] = useState<Versions>();
  const opening = useAction();
  const reading = useAction();
  const label = (side: 'mine' | 'theirs'): string =>
    t(conflict[side] === 'deleted' ? `conflict.delete.${side}` : `conflict.keep.${side}`);
  return (
    <div className="space-y-4">
      <Choices legend={t('conflict.which')} hidden>
        {(['mine', 'theirs'] as const).map((side) => (
          <Choice
            key={side}
            type="radio"
            name={conflict.id}
            checked={decision?.choice === side}
            onChange={() => {
              onDecision({ choice: side });
            }}
            label={label(side)}
          />
        ))}
        {kind === 'text' && (
          <Choice
            type="radio"
            name={conflict.id}
            checked={decision?.choice === 'edited'}
            onChange={() => {
              onDecision({ choice: 'edited' });
            }}
            label={t('conflict.edit')}
            help={t('conflict.edit.help')}
          />
        )}
      </Choices>
      <div className="flex flex-wrap gap-3">
        {decision?.choice === 'edited' && (
          <Button
            icon="external"
            busy={opening.busy}
            onClick={() => {
              opening.run(async () => {
                await call('project.conflictEditor', { id, conflict: conflict.id });
              });
            }}
          >
            {t('conflict.edit.open')}
          </Button>
        )}
        {kind === 'text' && !texts && !(settings.valuesLocked && conflict.private) && (
          <Button
            look="quiet"
            busy={reading.busy}
            onClick={() => {
              reading.run(async () => {
                setTexts(await call('project.conflictTexts', { id, conflict: conflict.id }));
              });
            }}
          >
            {t('conflict.show')}
          </Button>
        )}
      </div>
      {texts && (
        <div className="grid gap-4 min-[860px]:grid-cols-2">
          {(['mine', 'theirs'] as const).map((side) => (
            <figure key={side} className="min-w-0 space-y-1.5">
              <figcaption className="font-semibold">{t(`conflict.${side}`)}</figcaption>
              <pre
                tabIndex={0}
                aria-label={t(`conflict.${side}`)}
                role="region"
                className="max-h-80 overflow-auto rounded-dp bg-raised p-3 font-mono text-[0.87rem] select-text"
              >
                {texts[side]}
              </pre>
            </figure>
          ))}
        </div>
      )}
      <FailureBanner failure={opening.failure ?? reading.failure} />
    </div>
  );
}

function EnvConflict({ id, conflict, decision, onDecision }: ConflictProps): ReactNode {
  const { t } = useApp();
  const picks = decision?.choice === 'keys' ? decision.keys : {};
  return (
    <div className="space-y-4">
      <p className="max-w-[65ch] text-soft">{t('conflict.env')}</p>
      {conflict.keys.map((key) => (
        <EnvChoice
          key={key.key}
          id={id}
          conflict={conflict.id}
          entry={key}
          value={picks[key.key]}
          onChange={(side) => {
            onDecision({ choice: 'keys', keys: { ...picks, [key.key]: side } });
          }}
        />
      ))}
    </div>
  );
}

function EnvChoice({
  id,
  conflict,
  entry,
  value,
  onChange,
}: {
  id: string;
  conflict: string;
  entry: EnvKey;
  value: 'mine' | 'theirs' | undefined;
  onChange: (side: 'mine' | 'theirs') => void;
}): ReactNode {
  const { t } = useApp();
  const [shown, setShown] = useState<Versions>();
  const reading = useAction();
  const content = (side: 'mine' | 'theirs'): ReactNode => {
    if (entry[side] !== 'value') return t(`conflict.value.${entry[side]}`);
    if (shown) return <span className="font-mono break-all select-text">{shown[side]}</span>;
    return (
      <>
        <span aria-hidden="true">••••••••</span>
        <span className="sr-only">{t('conflict.value.hidden')}</span>
      </>
    );
  };
  return (
    <div className="rounded-dp border border-line p-4">
      <Choices legend={entry.key}>
        {(['mine', 'theirs'] as const).map((side) => (
          <Choice
            key={side}
            type="radio"
            name={`${conflict} ${entry.key}`}
            checked={value === side}
            onChange={() => {
              onChange(side);
            }}
            label={
              <>
                {t(`conflict.keep.${side}`)} <span className="ml-2 text-soft">{content(side)}</span>
              </>
            }
          />
        ))}
      </Choices>
      <Button
        look="quiet"
        className="mt-2"
        busy={reading.busy}
        onClick={() => {
          if (shown) setShown(undefined);
          else
            reading.run(async () => {
              setShown(await call('project.conflictKey', { id, conflict, key: entry.key }));
            });
        }}
      >
        {t(shown ? 'conflict.value.hide' : 'conflict.value.show', { key: entry.key })}
      </Button>
      <FailureBanner failure={reading.failure} />
    </div>
  );
}

// --- What was received --------------------------------------------------------------------------

export function Received({ outcome }: { outcome: ReceiveOutcome }): ReactNode {
  const { t } = useApp();
  const { received } = outcome;
  if (!received) return null;
  const { changed, notices, aside, asideFolder, impossible, exposed } = received;
  return (
    <section
      aria-label={t('received.title')}
      role="status"
      className="space-y-4 rounded-box border border-line bg-surface p-5"
    >
      <h2>{t('received.title')}</h2>
      {(['private', 'public'] as const).map((side) => {
        const { status, failure } = received[side];
        if (status === 'skipped') return null;
        const good = status !== 'failed';
        return (
          <div key={side} className="space-y-1">
            <p className="flex flex-wrap items-center gap-x-3">
              <span
                className={`inline-flex items-center gap-1.5 font-semibold ${side === 'private' ? 'text-private' : 'text-public'}`}
              >
                <Icon name={side === 'private' ? 'lock' : 'globe'} />
                {t(`common.${side}`)}
              </span>
              <span className={`inline-flex items-center gap-1.5 ${good ? '' : 'text-danger'}`}>
                <Icon name={good ? 'check' : 'alert'} className={good ? 'text-success' : ''} />
                {t(`received.${status}`)}
              </span>
            </p>
            {failure && (
              <div className="ml-6 space-y-1">
                <p>
                  {t(`error.${failure.code}.what`)} {t(`error.${failure.code}.do`)}
                </p>
                <TechnicalDetails text={failure.message} />
              </div>
            )}
          </div>
        );
      })}
      {changed > 0 && <p>{t('received.changed', { count: changed })}</p>}
      {exposed && <p>{t('received.exposed')}</p>}
      {notices.map((notice) => (
        <p key={notice} className="max-w-[65ch]">
          {t(`received.notice.${notice}`)}
        </p>
      ))}
      {asideFolder !== null && (
        <Banner title={t('received.aside', { count: aside.length })}>
          <p>{t('received.aside.text')}</p>
          <p>
            <FileName name={asideFolder} />
          </p>
          {names(aside)}
        </Banner>
      )}
      {impossible.length > 0 && <Impossible files={impossible} />}
      <Commands commands={outcome.commands} />
    </section>
  );
}

export function Impossible({ files }: { files: readonly string[] }): ReactNode {
  const { t } = useApp();
  return (
    <Banner title={t('impossible.title', { count: files.length })}>
      <p>{t('impossible.text')}</p>
      {names(files)}
    </Banner>
  );
}

// --- Between Windows and Linux ------------------------------------------------------------------

export function Traps({
  project,
  onChange,
}: {
  project: ProjectDetails;
  onChange: (project: ProjectDetails) => void;
}): ReactNode {
  const { t, announce } = useApp();
  const fixing = useAction();
  if (project.traps.length === 0) return null;
  const fix = (trap: Trap): ReactNode =>
    trap.kind === 'env-line-endings' && (
      <Button
        busy={fixing.busy}
        onClick={() => {
          fixing.run(async () => {
            onChange(await call('project.lineEndings', { id: project.id }));
            announce(t('trap.fixed'));
          });
        }}
      >
        {t('trap.fix')}
      </Button>
    );
  return (
    <>
      {project.traps.map((trap) => (
        <Banner key={trap.kind} title={t(`trap.${trap.kind}`)} actions={fix(trap) || undefined}>
          <p>{t(`trap.${trap.kind}.text`)}</p>
          {names(trap.files)}
        </Banner>
      ))}
      <FailureBanner failure={fixing.failure} />
    </>
  );
}

// --- After a recovery ---------------------------------------------------------------------------

/** Offers to install what the project needs. Nothing starts before the user agrees. */
export function Installers({ id }: { id: string }): ReactNode {
  const { t, announce } = useApp();
  const { data, reload, replace } = useLoad(() => call('project.installers', { id }));
  const [asked, setAsked] = useState<Installer>();
  const installing = useAction();
  if (!data || data.length === 0) return null;
  return (
    <Banner
      title={t('install.title')}
      actions={
        installing.busy ? (
          <Button
            onClick={() => {
              void call('project.cancel', { id });
            }}
          >
            {t('common.cancel')}
          </Button>
        ) : (
          data.map((installer) => (
            <Button
              key={installer.id}
              onClick={() => {
                setAsked(installer);
              }}
            >
              {t('install.button', { command: installer.command })}
            </Button>
          ))
        )
      }
    >
      <p>{t(installing.busy ? 'install.working' : 'install.text')}</p>
      <FailureBanner failure={installing.failure} />
      {asked && (
        <Dialog
          title={t('install.confirm.title')}
          confirm={t('install.confirm')}
          onClose={() => {
            setAsked(undefined);
          }}
          onConfirm={() => {
            setAsked(undefined);
            installing.run(
              async () => {
                await call('project.install', { id, installer: asked.id });
                replace(data.filter((item) => item.id !== asked.id));
                announce(t('install.done'));
              },
              () => {
                reload();
                return false;
              },
            );
          }}
        >
          <p>{t('install.confirm.text')}</p>
          <p className="rounded-dp bg-raised p-3 font-mono text-[0.93rem]">{asked.command}</p>
        </Dialog>
      )}
    </Banner>
  );
}
