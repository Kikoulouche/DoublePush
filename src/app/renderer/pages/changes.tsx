import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { PreviewFile, SendStep } from '../../../core/sync/send';
import type { ReceiveStep } from '../../../core/sync/receive';
import type {
  Decision,
  FindingView,
  ProjectDetails,
  ReceiveOutcome,
  SendOutcome,
} from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp } from '../context';
import {
  Banner,
  Button,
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
type Step = SendStep | ReceiveStep;
const LARGE = 50 * 1000 * 1000;

export function ChangesTab({
  project,
  onChange,
  onReload,
}: {
  project: ProjectDetails;
  onChange: (project: ProjectDetails) => void;
  onReload: () => void;
}): ReactNode {
  const { t } = useApp();
  const { id } = project;
  const [message, setMessage] = useState('');
  const [missing, setMissing] = useState(false);
  const [step, setStep] = useState<Step>('contacting');
  const [receiving, setReceiving] = useState(false);
  const [received, setReceived] = useState<ReceiveOutcome>();
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<SendOutcome>();
  const sending = useAction();
  const fixing = useAction();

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

  const send = (operation: () => Promise<SendOutcome>): void => {
    setStep('contacting');
    setCancelling(false);
    setReceiving(false);
    setResult(undefined);
    setReceived(undefined);
    sending.run(async () => {
      try {
        const outcome = await operation();
        setResult(outcome);
        const wrong = ['failed', 'behind', 'blocked'];
        if (![outcome.private, outcome.public].some(({ status }) => wrong.includes(status)))
          setMessage('');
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
  const sides = [project.private, project.public];
  // Once files have changed again, « Sent » would be read as the state of the new ones.
  const good =
    result && [result.private, result.public].every(({ status }) => GOOD.includes(status));
  const behind = sides.some((side) => side?.state === 'behind');
  const { conflicts } = project;
  const waiting = !nothingNew || sides.some((side) => side?.state === 'to-send');

  return (
    <div className="space-y-6">
      {project.exposed && <Exposed project={project} onChange={onChange} />}
      <FailureBanner failure={fixing.failure} />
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
      {result && !(good && waiting) && <Result result={result} />}
      <FailureBanner failure={sending.failure} />

      <div className="grid gap-4 min-[860px]:grid-cols-2">
        <Lane side="private" files={preview.private} empty={t('changes.nothing.private')} />
        <Lane
          side="public"
          files={preview.public ?? []}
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
              : SENDING.filter((item) => project.public !== null || item !== 'sending-public')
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
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              // Without a new file no version is recorded, so there is nothing to describe.
              if (!waiting) return;
              if (!nothingNew && message.trim() === '') {
                setMissing(true);
                return;
              }
              send(() => call('project.send', { id, message: message.trim() || 'Update' }));
            }}
          >
            {nothingNew ? (
              waiting && <p>{t('changes.unsent')}</p>
            ) : (
              <Field
                label={t('changes.message')}
                help={t(project.public ? 'changes.message.help' : 'changes.message.helpPrivate')}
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
            )}
            <div className="flex flex-wrap gap-3">
              {waiting && (
                <Button look={behind ? 'plain' : 'main'} type="submit" icon="up">
                  {t('changes.send')}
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
              {!behind && (
                <Button
                  icon="down"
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
  kept = 0,
}: {
  side: 'private' | 'public';
  files: readonly PreviewFile[];
  empty: string;
  kept?: number;
}): ReactNode {
  const { t, language } = useApp();
  return (
    <section className="min-w-0 rounded-[10px] border border-line bg-surface p-3.5">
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
                {side === 'public' && file.size > LARGE && (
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

const SENDING: readonly Step[] = ['contacting', 'committing', 'sending-private', 'sending-public'];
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
    <div className="space-y-4 rounded-[10px] border border-line bg-surface p-5">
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
  return (
    <section
      aria-label={t('result.title')}
      role="status"
      className="space-y-4 rounded-[10px] border border-line bg-surface p-5"
    >
      <h2>{t('result.title')}</h2>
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
