import { useState, type ReactNode } from 'react';
import type { EnvExample } from '../../../core/projects/envExample';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import { Banner, Button, Dialog, FailureBanner } from '../ui';

/** Offers a .env.example with the names of the keys, wherever one is missing or incomplete. */
export function EnvExamples({ id }: { id: string }): ReactNode {
  const { t, announce } = useApp();
  const { data, replace } = useLoad(() => call('project.envExamples', { id }));
  const [shown, setShown] = useState<EnvExample>();
  const { busy, failure, run } = useAction();
  const useful = (data ?? []).filter(({ added }) => added.length > 0);
  if (useful.length === 0) return null;
  return (
    <Banner title={t('envExample.title')}>
      <p>{t('envExample.text')}</p>
      <ul className="space-y-2">
        {useful.map((item) => (
          <li key={item.path} className="flex flex-wrap items-center gap-3">
            <span className="font-mono text-[0.93rem] break-all">{item.path}</span>
            <span className="text-soft">{t('envExample.keys', { count: item.added.length })}</span>
            <Button
              className="ml-auto"
              aria-label={`${t(item.exists ? 'envExample.complete' : 'envExample.create')} : ${item.path}`}
              onClick={() => {
                setShown(item);
              }}
            >
              {t(item.exists ? 'envExample.complete' : 'envExample.create')}
            </Button>
          </li>
        ))}
      </ul>
      {shown && (
        <Dialog
          title={shown.path}
          confirm={t(shown.exists ? 'envExample.complete' : 'envExample.create')}
          busy={busy}
          onClose={() => {
            setShown(undefined);
          }}
          onConfirm={() => {
            run(async () => {
              const { path, content } = shown;
              replace(await call('project.writeEnvExample', { id, path, content }));
              announce(t('envExample.done', { path }));
              setShown(undefined);
            });
          }}
        >
          <p>{t('envExample.preview')}</p>
          <pre
            tabIndex={0}
            aria-label={shown.path}
            className="max-h-64 overflow-auto rounded-dp bg-raised p-3 font-mono text-[0.87rem] select-text"
          >
            {shown.content}
          </pre>
          <FailureBanner failure={failure} />
        </Dialog>
      )}
    </Banner>
  );
}
