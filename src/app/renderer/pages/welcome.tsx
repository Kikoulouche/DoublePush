import { useState, type ReactNode } from 'react';
import type { AccountView } from '../../shared/contract';
import type { ThemeFile } from '../../shared/schema';
import { Logo } from '../app';
import { call } from '../api';
import { useAction, useApp, useLoad, type Route } from '../context';
import { Banner, Button, FailureBanner, Icon, PageTitle } from '../ui';
import { AccountForm } from './accounts';
import { LanguageAndTheme } from './appearance';
import { IdentityForm } from './identity';

const STEPS = ['appearance', 'git', 'private', 'public', 'end'] as const;

export function Welcome({
  mode,
  onCheckGit,
  onEnd,
}: {
  mode: ThemeFile['mode'];
  onCheckGit: () => Promise<void>;
  onEnd: (route: Route) => void;
}): ReactNode {
  const { t, start, settings, save } = useApp();
  const [at, setAt] = useState(0);
  const accounts = useLoad(() => call('accounts.list'));
  const { busy, failure, run } = useAction();
  const step = STEPS[at] ?? 'end';
  const ready =
    step !== 'git' ||
    ('version' in start.git && (start.gitIdentity !== null || settings.identity !== null));

  const end = (route: Route): void => {
    run(async () => {
      await save({ welcomed: true });
      onEnd(route);
    });
  };
  const known = (kind: AccountView['kind']): AccountView | undefined =>
    accounts.data?.find((account) => account.kind === kind);

  return (
    <main className="relative h-screen overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-7 px-8 py-10">
        <Logo mode={mode} className="h-9" />
        {at === 0 && (
          <div className="space-y-2">
            <h2 className="text-[1.2rem]">{t('welcome.title')}</h2>
            <p>{t('welcome.intro')}</p>
          </div>
        )}
        <div className="space-y-1">
          <p className="text-soft">{t('welcome.step', { step: at + 1, total: STEPS.length })}</p>
          <PageTitle key={step}>{t(`welcome.${step}`)}</PageTitle>
        </div>

        {step === 'appearance' && <LanguageAndTheme />}
        {step === 'git' && <GitStep onCheck={onCheckGit} />}
        {(step === 'private' || step === 'public') && (
          <ServiceStep
            key={step}
            step={step}
            account={known(step === 'private' ? 'forgejo' : 'github')}
            onDone={accounts.reload}
          />
        )}
        {step === 'end' && <p>{t('welcome.end.why')}</p>}

        <FailureBanner failure={failure} />
        <div className="flex flex-wrap gap-3 border-t border-line pt-6">
          {at > 0 && (
            <Button
              onClick={() => {
                setAt(at - 1);
              }}
            >
              {t('common.back')}
            </Button>
          )}
          {step === 'end' ? (
            <>
              <Button
                look="main"
                busy={busy}
                onClick={() => {
                  end({ page: 'add' });
                }}
              >
                {t('welcome.start')}
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  end({ page: 'projects' });
                }}
              >
                {t('welcome.explore')}
              </Button>
            </>
          ) : (
            ready && (
              <Button
                look={
                  (step === 'private' && !known('forgejo')) ||
                  (step === 'public' && !known('github'))
                    ? 'plain'
                    : 'main'
                }
                onClick={() => {
                  setAt(at + 1);
                }}
              >
                {(step === 'private' && !known('forgejo')) ||
                (step === 'public' && !known('github'))
                  ? t('welcome.later')
                  : t('common.next')}
              </Button>
            )
          )}
        </div>
      </div>
    </main>
  );
}

function GitStep({ onCheck }: { onCheck: () => Promise<void> }): ReactNode {
  const { t, start } = useApp();
  const checking = useAction();
  const link = useAction();
  const { git, platform } = start;
  if ('version' in git)
    return (
      <div className="space-y-6">
        <p className="flex items-center gap-2">
          <Icon name="check" className="text-success" />
          {t('welcome.git.ok', { version: git.version })}
        </p>
        <IdentityForm />
      </div>
    );
  return (
    <div className="space-y-4">
      <p>{t('welcome.git.why')}</p>
      <Banner tone="danger" title={t(`error.${git.failure.code}.what`)}>
        <p>{t(platform === 'linux' ? 'welcome.git.linux' : 'welcome.git.windows')}</p>
      </Banner>
      <FailureBanner failure={link.failure} />
      <div className="flex flex-wrap gap-3">
        <Button
          look="main"
          busy={checking.busy}
          onClick={() => {
            checking.run(onCheck);
          }}
        >
          {t('welcome.git.check')}
        </Button>
        <Button
          icon="external"
          onClick={() => {
            link.run(async () => {
              await call('app.link', { to: 'git' });
            });
          }}
        >
          {t('welcome.git.download')}
        </Button>
      </div>
    </div>
  );
}

function ServiceStep({
  step,
  account,
  onDone,
}: {
  step: 'private' | 'public';
  account: AccountView | undefined;
  onDone: () => void;
}): ReactNode {
  const { t } = useApp();
  return (
    <div className="space-y-5">
      <p>{t(`welcome.${step}.why`)}</p>
      {account ? (
        <p className="flex items-center gap-2" role="status">
          <Icon name="check" className="text-success" />
          {t('welcome.connected', { url: account.url, login: account.login })}
        </p>
      ) : (
        <AccountForm first={step === 'private' ? 'forgejo' : 'github'} onDone={onDone} />
      )}
    </div>
  );
}
