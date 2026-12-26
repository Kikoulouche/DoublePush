import { useState, type ReactNode } from 'react';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import { Button, Choice, Choices, Dialog, FailureBanner, Icon, Loading, LongList } from '../ui';
import { exactly, size } from '../ui/format';

/** The versions of a file on the private side. One of them can come back. */
export function FileVersions({
  id,
  path,
  first,
  onClose,
}: {
  id: string;
  path: string;
  /** The commit to start from. */
  first?: string | undefined;
  onClose: () => void;
}): ReactNode {
  const { t, language, announce } = useApp();
  const { data, failure } = useLoad(() => call('project.fileVersions', { id, path }));
  const [chosen, setChosen] = useState(first);
  const restoring = useAction();
  const isPossible = data?.some((item) => item.commit === chosen && item.size !== null) ?? false;
  return (
    <Dialog
      title={t('restore.title')}
      confirm={t('restore.confirm')}
      busy={restoring.busy}
      ready={isPossible}
      onClose={onClose}
      onConfirm={() => {
        if (chosen === undefined) return;
        restoring.run(async () => {
          const { backup } = await call('project.restoreFile', { id, path, commit: chosen });
          announce(t(backup === null ? 'restore.done' : 'restore.doneWithCopy', { path }));
          onClose();
        });
      }}
    >
      <p className="font-mono text-[0.93rem] break-all">{path}</p>
      <p className="text-soft">{t('restore.help')}</p>
      <FailureBanner failure={failure ?? restoring.failure} />
      {!data && !failure && <Loading />}
      {data?.length === 0 && <p>{t('restore.none')}</p>}
      {data && data.length > 0 && (
        <div className="max-h-72 overflow-y-auto pr-2">
          <Choices legend={t('restore.versions')}>
            {data.map((version) => (
              <Choice
                key={version.commit}
                type="radio"
                name="file-version"
                checked={chosen === version.commit}
                onChange={() => {
                  setChosen(version.commit);
                }}
                label={exactly(version.at, language)}
                help={[
                  version.subject,
                  version.size === null ? t('restore.deleted') : size(version.size, language),
                  ...(version.current ? [t('restore.current')] : []),
                ].join(', ')}
              />
            ))}
          </Choices>
        </div>
      )}
    </Dialog>
  );
}

/** The files of a line of the history. */
export function CommitFiles({ id, commit }: { id: string; commit: string }): ReactNode {
  const { t } = useApp();
  const { data, failure } = useLoad(() => call('project.commitFiles', { id, commit }));
  const [path, setPath] = useState<string>();
  if (failure) return <FailureBanner failure={failure} />;
  if (!data) return <Loading />;
  return (
    <div className="space-y-2 rounded-dp bg-raised p-3">
      {data.length === 0 && <p className="text-soft">{t('restore.noFile')}</p>}
      <LongList items={data} step={50} className="space-y-1">
        {(file) => (
          <li key={file.path} className="flex flex-wrap items-center gap-x-3">
            <span className="min-w-0 font-mono text-[0.9rem] break-all">{file.path}</span>
            <span className="text-[0.87rem] text-soft">{t(`changes.kind.${file.kind}`)}</span>
            <Button
              look="quiet"
              className="ml-auto"
              aria-label={`${t('restore.open')} : ${file.path}`}
              onClick={() => {
                setPath(file.path);
              }}
            >
              <Icon name="refresh" />
              {t('restore.open')}
            </Button>
          </li>
        )}
      </LongList>
      {path !== undefined && (
        <FileVersions
          id={id}
          path={path}
          first={commit}
          onClose={() => {
            setPath(undefined);
          }}
        />
      )}
    </div>
  );
}
