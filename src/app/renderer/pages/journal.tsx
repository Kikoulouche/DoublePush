import { useState, type ReactNode } from 'react';
import type { JournalEntry } from '../../shared/contract';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import {
  Button,
  Commands,
  Dialog,
  FailureBanner,
  Icon,
  LongList,
  Loading,
  PageTitle,
  TechnicalDetails,
  type IconName,
} from '../ui';
import { exactly, when } from '../ui/format';

const OUTCOMES: Record<JournalEntry['outcome'], { icon: IconName; color: string }> = {
  ok: { icon: 'check', color: 'text-success' },
  partial: { icon: 'alert', color: 'text-danger' },
  failed: { icon: 'alert', color: 'text-danger' },
  waiting: { icon: 'info', color: 'text-soft' },
  cancelled: { icon: 'stop', color: 'text-soft' },
};

export function JournalPage(): ReactNode {
  const { t, announce } = useApp();
  const { data, failure, reload } = useLoad(() => call('journal.list'));
  const [asking, setAsking] = useState(false);
  const action = useAction();
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <PageTitle>{t('journal.title')}</PageTitle>
        {data && data.length > 0 && (
          <div className="flex flex-wrap gap-3">
            <Button
              icon="journal"
              onClick={() => {
                action.run(async () => {
                  await navigator.clipboard.writeText(await call('journal.report'));
                  announce(t('common.copied'));
                });
              }}
            >
              {t('journal.report')}
            </Button>
            <Button
              onClick={() => {
                setAsking(true);
              }}
            >
              {t('journal.clear')}
            </Button>
          </div>
        )}
      </header>
      <FailureBanner failure={action.failure ?? failure} />
      {!data && !failure && <Loading />}
      {data?.length === 0 && <p className="text-soft">{t('journal.empty')}</p>}
      {data && data.length > 0 && (
        <>
          <p className="text-soft">{t('journal.report.help')}</p>
          <LongList items={data} step={50} className="divide-y divide-line">
            {(entry) => <Entry key={entry.id} entry={entry} />}
          </LongList>
        </>
      )}
      {asking && (
        <Dialog
          title={t('journal.clear.title')}
          confirm={t('journal.clear')}
          look="danger"
          busy={action.busy}
          onClose={() => {
            setAsking(false);
          }}
          onConfirm={() => {
            action.run(async () => {
              await call('journal.clear');
              setAsking(false);
              reload();
            });
          }}
        >
          <p>{t('journal.clear.text')}</p>
        </Dialog>
      )}
    </>
  );
}

function Entry({ entry }: { entry: JournalEntry }): ReactNode {
  const { t, language } = useApp();
  const { icon, color } = OUTCOMES[entry.outcome];
  return (
    <li className="space-y-1.5 py-3.5">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-semibold">{t(`journal.action.${entry.action}`)}</span>
        {entry.project !== null && <span className="break-words">{entry.project}</span>}
        <span className={color}>
          <Icon name={icon} className="mr-1.5" />
          {t(`journal.outcome.${entry.outcome}`)}
        </span>
        <time
          dateTime={entry.at}
          title={exactly(entry.at, language)}
          className="ml-auto text-[0.93rem] text-soft"
        >
          {when(entry.at, language)}
        </time>
      </div>
      {(['private', 'public'] as const).map((side) => {
        const status = entry[side];
        if (status === null || status === 'skipped') return null;
        return (
          <p key={side} className="flex items-center gap-2">
            <span className={side === 'private' ? 'text-private' : 'text-public'}>
              <Icon name={side === 'private' ? 'lock' : 'globe'} className="mr-1.5" />
              {t(`common.${side}`)}
            </span>
            {t(`result.${status}`)}
          </p>
        );
      })}
      {entry.failure && (
        <>
          <p>
            {t(`error.${entry.failure.code}.what`)} {t(`error.${entry.failure.code}.do`)}
          </p>
          <TechnicalDetails text={entry.failure.message} />
        </>
      )}
      <Commands commands={entry.commands} />
    </li>
  );
}
