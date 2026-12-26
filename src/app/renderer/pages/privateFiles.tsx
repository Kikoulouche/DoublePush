import { useMemo, useState, type ReactNode } from 'react';
import { call } from '../api';
import { useApp, useLoad } from '../context';
import { Button, FailureBanner, Icon, LongList, Loading } from '../ui';
import { size } from '../ui/format';
import { EnvExamples } from './envExample';
import { FileVersions } from './restore';

export function PrivateFilesTab({ id }: { id: string }): ReactNode {
  const { t, language } = useApp();
  const { data, failure } = useLoad(() => call('project.privateFiles', { id }));
  const [text, setText] = useState('');
  const [path, setPath] = useState<string>();
  const found = useMemo(() => {
    const wanted = text.trim().toLowerCase();
    return (data ?? []).filter((file) => file.path.toLowerCase().includes(wanted));
  }, [data, text]);

  if (failure) return <FailureBanner failure={failure} />;
  if (!data) return <Loading />;
  if (data.length === 0) return <p className="text-soft">{t('privateFiles.empty')}</p>;
  return (
    <div className="space-y-4">
      <p>{t('privateFiles.intro')}</p>
      <EnvExamples id={id} />
      <input
        type="search"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
        aria-label={t('privateFiles.search')}
        placeholder={t('privateFiles.search')}
        className="w-full rounded-dp border border-edge bg-surface px-3 py-2"
      />
      {found.length === 0 && <p className="text-soft">{t('privateFiles.noMatch')}</p>}
      <LongList items={found} className="divide-y divide-line">
        {(file) => (
          <li key={file.path} className="flex items-baseline gap-4 py-2">
            <span className="min-w-0 font-mono text-[0.9rem] break-all text-private">
              <Icon name="lock" className="mr-2" />
              {file.path}
            </span>
            <span className="ml-auto flex-none text-[0.93rem] text-soft">
              {size(file.size, language)},{' '}
              {t(file.saved ? 'privateFiles.saved' : 'privateFiles.unsaved')}
            </span>
            <span className="w-32 flex-none text-right">
              {file.saved && (
                <Button
                  look="quiet"
                  aria-label={`${t('restore.open')} : ${file.path}`}
                  onClick={() => {
                    setPath(file.path);
                  }}
                >
                  {t('restore.open')}
                </Button>
              )}
            </span>
          </li>
        )}
      </LongList>
      {path !== undefined && (
        <FileVersions
          id={id}
          path={path}
          onClose={() => {
            setPath(undefined);
          }}
        />
      )}
    </div>
  );
}
