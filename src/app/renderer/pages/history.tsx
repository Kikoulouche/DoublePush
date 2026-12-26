import { useState, type ReactNode } from 'react';
import type { HistoryEntry, HistorySide } from '../../../core/projects/history';
import { call } from '../api';
import { useApp, useLoad } from '../context';
import { Button, FailureBanner, Icon, LongList, Loading } from '../ui';
import { exactly, when } from '../ui/format';
import { CommitFiles } from './restore';

const LIMIT = 200;

function Mark({
  side,
  state,
}: {
  side: 'private' | 'public';
  state: HistorySide | undefined;
}): ReactNode {
  const { t, advanced } = useApp();
  if (!state) return null;
  const label = t(`history.${state.sent ? 'sent' : 'unsent'}.${side}`);
  return (
    <span
      title={label}
      className={`inline-flex items-center gap-1.5 ${side === 'private' ? 'text-private' : 'text-public'}`}
    >
      <Icon name={side === 'private' ? 'lock' : 'globe'} />
      {advanced && <code className="font-mono text-[0.87rem]">{state.oid.slice(0, 7)}</code>}
      <Icon name={state.sent ? 'check' : 'up'} className="text-soft" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function HistoryTab({ id, hasPublic }: { id: string; hasPublic: boolean }): ReactNode {
  const { t, language } = useApp();
  const { data, failure } = useLoad(() => call('project.history', { id }));
  const [open, setOpen] = useState<string>();
  if (failure) return <FailureBanner failure={failure} />;
  if (!data) return <Loading />;
  if (data.length === 0) return <p className="text-soft">{t('history.empty')}</p>;

  const line = (entry: HistoryEntry): ReactNode => {
    const commit = entry.private?.oid;
    const isOpen = commit !== undefined && open === commit;
    return (
      <li
        key={entry.private?.oid ?? entry.public?.oid}
        className="flex flex-wrap items-center gap-x-5 gap-y-1 py-2.5"
      >
        <span className="min-w-0 flex-1 basis-64 break-words">{entry.subject}</span>
        <span className="flex gap-4">
          <Mark side="private" state={entry.private} />
          {hasPublic && <Mark side="public" state={entry.public} />}
        </span>
        <time
          dateTime={entry.at}
          title={exactly(entry.at, language)}
          className="w-36 text-right text-[0.93rem] text-soft"
        >
          {when(entry.at, language)}
        </time>
        <span className="w-28 text-right">
          {commit !== undefined && (
            <Button
              look="quiet"
              aria-expanded={isOpen}
              aria-label={`${t('restore.files')} : ${entry.subject}`}
              onClick={() => {
                setOpen(isOpen ? undefined : commit);
              }}
            >
              {t('restore.files')}
            </Button>
          )}
        </span>
        {isOpen && (
          <div className="w-full">
            <CommitFiles id={id} commit={commit} />
          </div>
        )}
      </li>
    );
  };
  return (
    <div className="space-y-4">
      <LongList items={data} className="divide-y divide-line">
        {line}
      </LongList>
      {data.length >= LIMIT && <p className="text-soft">{t('history.limit')}</p>}
    </div>
  );
}
