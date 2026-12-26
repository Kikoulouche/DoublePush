import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PreviewFile, SendStep } from '../../../core/sync/send';
import type { ReceiveStep } from '../../../core/sync/receive';
import type {
  CommandStep,
  Decision,
  FindingView,
  ProjectDetails,
  ReceiveOutcome,
  SendOutcome,
} from '../../shared/contract';
import {
  COMMIT_TYPES,
  conventional,
  fillTemplate,
  isConventional,
  isScope,
  type CommitType,
} from '../../shared/message';
import { settingsFor } from '../../shared/settings';
import { call } from '../api';
import { useAction, useApp, useShortcut } from '../context';
import {
  Banner,
  Button,
  Choice,
  Commands,
  FailureBanner,
  Field,
  Icon,
  LaneTitle,
  LongList,
  Spinner,
  TechnicalDetails,
} from '../ui';
import { size } from '../ui/format';
import { FindingList, FindingsWithRemedies } from './findings';
import { Behind, Conflicts, Received, Traps } from './receive';

const GOOD: readonly string[] = ['sent', 'up-to-date', 'nothing-to-send', 'skipped'];
type Step = SendStep | ReceiveStep | CommandStep;

export function ChangesTab({
  project,
  onChange,
  onReload,
}: {
  project: ProjectDetails;
  onChange: (project: ProjectDetails) => void;
  onReload: () => void;
}): ReactNode {
  const { t, settings } = useApp();
  const { id, automation } = project;
  const own = settingsFor(settings, id);
  const [sides, setSides] = useState(own.destination);
  const [message, setMessage] = useState('');
  const [type, setType] = useState<CommitType>('feat');
  const [scope, setScope] = useState('');
  const [breaking, setBreaking] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const [missing, setMissing] = useState(false);
  const [step, setStep] = useState<Step>('contacting');
  const [receiving, setReceiving] = useState(false);
  const [received, setReceived] = useState<ReceiveOutcome>();
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<SendOutcome>();
  const sending = useAction();
  const fixing = useAction();
  const writing = useAction();
  const exporting = useAction();

  useEffect(
    () =>
      window.doublepush.onStep((event) => {
        if (event.id === id) setStep(event.step);
      }),
    [id],
  );

  // A send started before the page was left and opened again: nobody else tells when it ends.
  const elsewhere = project.busy && !sending.busy;
  useEffect(() => {
    if (!elsewhere) return undefined;
    const timer = setInterval(onReload, 1500);
    return () => {
      clearInterval(timer);
    };
  }, [elsewhere, onReload]);

  const send = (operation: () => Promise<SendOutcome>, first: Step = 'contacting'): void => {
    setStep(first);
    setCancelling(false);
    setReceiving(false);
    setResult(undefined);
    setReceived(undefined);
    sending.run(async () => {
      try {
        const outcome = await operation();
        setResult(outcome);
        const wrong = ['failed', 'behind', 'blocked'];
        const isBad = [outcome.private, outcome.public].some(({ status }) =>
          wrong.includes(status),
        );
        // Nothing was recorded without the database: the message is still to be used.
        if (!isBad && outcome.databaseFailure === null) setMessage('');
      } finally {
        onReload();
      }
    });
  };

  const receive = (decisions: Readonly<Record<string, Decision>> = {}): void => {
    setStep('contacting');
    setCancelling(false);
    setReceiving(true);
    setResult(undefined);
    setReceived(undefined);
    sending.run(async () => {
      try {
        setReceived(await call('project.receive', { id, decisions }));
      } finally {
        onReload();
      }
    });
  };

  // What the preview finds in the files, and what the send found in the commits.
  const findings = useMemo(() => {
    const all = new Map<string, FindingView>();
    for (const view of [...(result?.findings ?? []), ...project.findings])
      all.set(view.finding.fingerprint, view);
    return [...all.values()];
  }, [result, project.findings]);

  const { preview } = project;
  const working = sending.busy || project.busy;
  const nothingNew = preview.private.length === 0 && (preview.public?.length ?? 0) === 0;
  const states = [project.private, project.public];
  // Once files have changed again, « Sent » would be read as the state of the new ones.
  const good =
    result && [result.private, result.public].every(({ status }) => GOOD.includes(status));
  const behind = states.some((side) => side?.state === 'behind');
  const { conflicts } = project;
  // A side this send left aside still has something to receive: the result stays true.
  const isOld = (['private', 'public'] as const).some(
    (side) =>
      result?.[side].status !== 'skipped' &&
      ((preview[side]?.length ?? 0) > 0 || project[side]?.state === 'to-send'),
  );
  const waiting = !nothingNew || states.some((side) => side?.state === 'to-send');
  const canSend = !working && conflicts.length === 0;
  useShortcut('send', () => form.current?.requestSubmit(), canSend && waiting);
  useShortcut(
    'receive',
    () => {
      receive();
    },
    canSend,
  );

  const deliver = (withoutDatabase: boolean): void => {
    // Without a new file no version is recorded, so there is nothing to describe.
    if (!waiting) return;
    const text = message.trim();
    if (!nothingNew && text === '') {
      setMissing(true);
      return;
    }
    if (own.conventional && !isScope(scope)) return;
    const full =
      text === '' || !own.conventional || isConventional(text)
        ? text || 'Update'
        : conventional({ type, scope, breaking, text });
    const target = project.public ? sides : 'private';
    send(
      () => call('project.send', { id, message: full, sides: target, withoutDatabase }),
      automation.before.length > 0 ? 'running-before' : 'contacting',
    );
  };
  const { database } = project;

  return (
    <div className="space-y-6">
      {project.exposed && <Exposed project={project} onChange={onChange} />}
      <FailureBanner failure={fixing.failure ?? exporting.failure} />
      {(findings.length > 0 || project.checkFailure) && (
        <Banner tone="danger" title={t('blocked.title')}>
          <p>{t(findings.length > 0 ? 'blocked.text' : 'blocked.checkFailed')}</p>
          {project.checkFailure && <TechnicalDetails text={project.checkFailure.message} />}
          <FindingsWithRemedies
            findings={findings}
            busy={fixing.busy || working}
            onRemedy={({ fingerprint }, remedy) => {
              fixing.run(async () => {
                onChange(await call('project.remedy', { id, fingerprint, remedy }));
                setResult(undefined);
              });
            }}
          />
        </Banner>
      )}

      {!working && conflicts.length > 0 && (
        <Conflicts
          // Other conflicts, or other versions of the same files, start the choices again.
          key={conflicts.map((conflict) => conflict.id).join()}
          id={id}
          conflicts={conflicts}
          onDecided={receive}
          onLeave={onReload}
        />
      )}
      {!working && conflicts.length === 0 && behind && (
        <Behind
          onReceive={() => {
            receive();
          }}
        />
      )}
      {received && <Received outcome={received} />}
      {result?.databaseFailure && !working && (
        <FailureBanner
          failure={result.databaseFailure}
          actions={
            <>
              <Button
                onClick={() => {
                  deliver(true);
                }}
              >
                {t('db.without')}
              </Button>
              <Button
                onClick={() => {
                  deliver(false);
                }}
              >
                {t('common.tryAgain')}
              </Button>
            </>
          }
        />
      )}
      {result && result.databaseFailure === null && (result.commandFailure || !(good && isOld)) && (
        <Result result={result} />
      )}
      <FailureBanner failure={sending.failure} />

      <div className="grid gap-4 min-[860px]:grid-cols-2">
        <Lane
          side="private"
          files={preview.private}
          empty={t('changes.nothing.private')}
          limit={own.sizeWarning}
        />
        <Lane
          side="public"
          files={preview.public ?? []}
          limit={own.sizeWarning}
          empty={t(preview.public ? 'changes.nothing.public' : 'changes.none')}
          kept={preview.public ? preview.private.filter((file) => file.private).length : 0}
        />
      </div>

      <Traps project={project} onChange={onChange} />
      {project.skipped.length > 0 && (
        <Banner title={t('skipped.title', { count: project.skipped.length })}>
          <LongList items={project.skipped} step={20} className="space-y-1">
            {(item) => (
              <li key={item.path}>
                <span className="font-mono text-[0.93rem] break-all">{item.path}</span>
                <span className="text-soft"> — {t(`skipped.${item.reason}`)}</span>
              </li>
            )}
          </LongList>
        </Banner>
      )}

      {working ? (
        <Progress
          step={step}
          steps={
            receiving || RECEIVING.some((item) => item === step && item !== 'contacting')
              ? RECEIVING
              : SENDING.filter(
                  (item) =>
                    (project.public !== null || item !== 'sending-public') &&
                    (automation.before.length > 0 || item !== 'running-before') &&
                    (automation.after.length > 0 || item !== 'running-after') &&
                    (database !== null || item !== 'exporting'),
                )
          }
          cancelling={cancelling}
          onCancel={() => {
            setCancelling(true);
            void call('project.cancel', { id });
          }}
        />
      ) : (
        conflicts.length === 0 && (
          <form
            ref={form}
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              deliver(false);
            }}
          >
            {nothingNew ? (
              waiting && <p>{t('changes.unsent')}</p>
            ) : (
              <>
                {own.templates.length > 0 && (
                  <Field label={t('sending.template')}>
                    {(props) => (
                      <select
                        {...props}
                        value=""
                        onChange={(event) => {
                          const files = preview.private.length;
                          const { name, branch } = project;
                          const values = { project: name, branch, files };
                          setMessage(fillTemplate(event.target.value, values));
                          setMissing(false);
                        }}
                      >
                        <option value="">{t('sending.template.none')}</option>
                        {own.templates.map((template) => (
                          <option key={template}>{template}</option>
                        ))}
                      </select>
                    )}
                  </Field>
                )}
                {own.conventional && (
                  <div className="space-y-4">
                    <div className="grid gap-4 min-[860px]:grid-cols-2">
                      <Field label={t('sending.type')}>
                        {(props) => (
                          <select
                            {...props}
                            value={type}
                            onChange={(event) => {
                              setType(event.target.value as CommitType);
                            }}
                          >
                            {COMMIT_TYPES.map((item) => (
                              <option key={item} value={item}>
                                {t(`sending.type.${item}`)}
                              </option>
                            ))}
                          </select>
                        )}
                      </Field>
                      <Field
                        label={t('sending.scope')}
                        error={isScope(scope) ? undefined : t('sending.scope.invalid')}
                      >
                        {(props) => (
                          <input
                            {...props}
                            maxLength={40}
                            value={scope}
                            onChange={(event) => {
                              setScope(event.target.value.trim());
                            }}
                          />
                        )}
                      </Field>
                    </div>
                    <Choice
                      type="checkbox"
                      checked={breaking}
                      onChange={setBreaking}
                      label={t('sending.breaking')}
                    />
                  </div>
                )}
                <Field
                  label={t('changes.message')}
                  help={t(
                    project.public && sides !== 'private'
                      ? 'changes.message.help'
                      : 'changes.message.helpPrivate',
                  )}
                  error={missing ? t('changes.message.missing') : undefined}
                >
                  {(props) => (
                    <textarea
                      {...props}
                      rows={2}
                      value={message}
                      onChange={(event) => {
                        setMessage(event.target.value);
                        setMissing(false);
                      }}
                    />
                  )}
                </Field>
                {settings.ai.enabled && (preview.public?.length ?? 0) > 0 && (
                  <div className="space-y-3">
                    <FailureBanner failure={writing.failure} />
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        busy={writing.busy}
                        disabled={findings.length > 0 || project.exposed}
                        onClick={() => {
                          writing.run(async () => {
                            setMessage(await call('ai.message', { id }));
                            setMissing(false);
                          });
                        }}
                      >
                        {t('ai.message')}
                      </Button>
                      {writing.busy && (
                        <Button
                          onClick={() => {
                            void call('project.cancel', { id });
                          }}
                        >
                          {t('common.cancel')}
                        </Button>
                      )}
                      <span className="text-[0.93rem] text-soft">{t('ai.message.help')}</span>
                    </div>
                  </div>
                )}
              </>
            )}
            {waiting && database !== null && sides !== 'public' && (
              <p className="text-soft">{t('db.before', { name: database })}</p>
            )}
            {waiting && project.public && (
              <Field
                label={t('sending.to')}
                help={sides === 'public' ? t('sending.public.warning') : undefined}
              >
                {(props) => (
                  <select
                    {...props}
                    className={`${props.className} max-w-sm`}
                    value={sides}
                    onChange={(event) => {
                      setSides(event.target.value as typeof sides);
                    }}
                  >
                    {(['both', 'private', 'public'] as const).map((item) => (
                      <option key={item} value={item}>
                        {t(`sending.${item}`)}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
            <div className="flex flex-wrap gap-3">
              {waiting && (
                <Button look={behind ? 'plain' : 'main'} type="submit" icon="up" shortcut="send">
                  {t(
                    sides === 'both' || !project.public ? 'changes.send' : `changes.send.${sides}`,
                  )}
                </Button>
              )}
              {project.canRetry && (
                <Button
                  icon="refresh"
                  onClick={() => {
                    send(() => call('project.retry', { id }));
                  }}
                >
                  {t('changes.retry')}
                </Button>
              )}
              {!waiting && database !== null && (
                // Nobody knows whether its data changed: the export will tell.
                <Button
                  onClick={() => {
                    exporting.run(async () => {
                      await call('project.databaseExport', { id });
                      onReload();
                    });
                  }}
                  busy={exporting.busy}
                >
                  {t('db.exportThis', { name: database })}
                </Button>
              )}
              {!behind && (
                <Button
                  icon="down"
                  shortcut="receive"
                  onClick={() => {
                    receive();
                  }}
                >
                  {t('changes.receive')}
                </Button>
              )}
            </div>
          </form>
        )
      )}
    </div>
  );
}

function Exposed({
  project,
  onChange,
}: {
  project: ProjectDetails;
  onChange: (project: ProjectDetails) => void;
}): ReactNode {
  const { t } = useApp();
  const { busy, failure, run } = useAction();
  return (
    <Banner
      tone="danger"
      title={t('exposed.title')}
      actions={
        <Button
          busy={busy}
          onClick={() => {
            run(async () => {
              onChange(await call('project.keysChanged', { id: project.id }));
            });
          }}
        >
          {t('exposed.done')}
        </Button>
      }
    >
      <p>{t('exposed.text')}</p>
      <FindingList findings={project.exposedFindings} />
      <p>{t('exposed.closed')}</p>
      <FailureBanner failure={failure} />
    </Banner>
  );
}

function Lane({
  side,
  files,
  empty,
  limit,
  kept = 0,
}: {
  side: 'private' | 'public';
  files: readonly PreviewFile[];
  empty: string;
  /** In megabytes. */
  limit: number;
  kept?: number;
}): ReactNode {
  const { t, language } = useApp();
  return (
    <section className="min-w-0 rounded-box border border-line bg-surface p-3.5">
      <LaneTitle side={side} />
      <div className="space-y-2 px-1 pt-3">
        {files.length === 0 && <p className="text-soft">{empty}</p>}
        <LongList items={files} className="space-y-1.5">
          {(file) => (
            <li key={file.path} className="flex items-baseline gap-2">
              <span
                className={`min-w-0 font-mono text-[0.9rem] break-all ${file.private ? 'text-private' : ''} ${file.kind === 'deleted' ? 'line-through' : ''}`}
              >
                {file.private && (
                  <>
                    <Icon name="lock" className="mr-1.5" />
                    <span className="sr-only">{t('changes.privateFile')} : </span>
                  </>
                )}
                {file.path}
              </span>
              <span className="ml-auto flex-none text-[0.87rem] text-soft">
                {side === 'public' && file.size > limit * 1_000_000 && (
                  <span className="mr-2 text-danger">
                    <Icon name="alert" /> {t('changes.largeFile')}, {size(file.size, language)}
                  </span>
                )}
                {t(`changes.kind.${file.kind}`)}
              </span>
            </li>
          )}
        </LongList>
        {kept > 0 && <p className="text-soft">{t('changes.kept', { count: kept })}</p>}
      </div>
    </section>
  );
}

const SENDING: readonly Step[] = [
  'running-before',
  'exporting',
  'contacting',
  'committing',
  'sending-private',
  'sending-public',
  'running-after',
];
const RECEIVING: readonly Step[] = ['contacting', 'saving', 'merging', 'applying'];

function Progress({
  step,
  steps,
  cancelling,
  onCancel,
}: {
  step: Step;
  steps: readonly Step[];
  cancelling: boolean;
  onCancel: () => void;
}): ReactNode {
  const { t } = useApp();
  const at = steps.indexOf(step);
  return (
    <div className="space-y-4 rounded-box border border-line bg-surface p-5">
      <p role="status" className="sr-only">
        {t(`step.${step}`)}
      </p>
      <ol className="space-y-2">
        {steps.map((item, position) => {
          return (
            <li
              key={item}
              aria-current={item === step ? 'step' : undefined}
              className={`flex items-center gap-3 ${position > at ? 'text-soft' : ''}`}
            >
              <span className="flex w-5 justify-center">
                {position < at && <Icon name="check" className="text-success" />}
                {position === at && <Spinner />}
              </span>
              {t(`step.${item}`)}
            </li>
          );
        })}
      </ol>
      <Button disabled={cancelling} onClick={onCancel}>
        {t(cancelling ? 'changes.cancelling' : 'changes.cancel')}
      </Button>
    </div>
  );
}

function Result({ result }: { result: SendOutcome }): ReactNode {
  const { t } = useApp();
  const { commandFailure } = result;
  return (
    <section
      aria-label={t('result.title')}
      role="status"
      className="space-y-4 rounded-box border border-line bg-surface p-5"
    >
      <h2>{t('result.title')}</h2>
      {commandFailure && (
        <Banner tone="danger" title={t(`command.failed.${commandFailure.when}`)}>
          <TechnicalDetails text={commandFailure.failure.message} />
        </Banner>
      )}
      {(['private', 'public'] as const).map((side) => {
        const { status, failure } = result[side];
        if (status === 'skipped') return null;
        const good = GOOD.includes(status);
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
                {t(`result.${status}`)}
              </span>
            </p>
            {failure && status !== 'behind' && (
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
      <Commands commands={result.commands} />
    </section>
  );
}
