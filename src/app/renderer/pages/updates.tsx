import { useEffect, useState, type ReactNode } from 'react';
import type { UpdateView } from '../../shared/contract';
import type { Settings } from '../../shared/schema';
import { call } from '../api';
import { useAction, useApp, useLoad } from '../context';
import { Banner, Button, Choice, Choices, FailureBanner } from '../ui';
import { exactly, size } from '../ui/format';
import { Setting } from './search';

/** Follows what happens to the new versions. undefined: not known yet. */
export function useUpdates(): {
  view: UpdateView | undefined;
  setView: (view: UpdateView) => void;
} {
  const { data, replace } = useLoad(() => call('updates.state'));
  useEffect(() => window.doublepush.onUpdate(replace), [replace]);
  return { view: data, setView: replace };
}

const MODES = ['automatic', 'notify', 'never'] as const;
const CHANNELS = ['stable', 'beta'] as const;

export function UpdateSettings(): ReactNode {
  const { t, settings, save, start, language } = useApp();
  const { view, setView } = useUpdates();
  const saving = useAction();
  const checking = useAction();
  const { updates } = settings;
  const change = (next: Partial<Settings['updates']>): void => {
    saving.run(() => save({ updates: { ...updates, ...next } }));
  };
  // "Automatic" would promise what a package manager does.
  const isManaged = view !== undefined && ['deb', 'rpm', 'pacman', 'aur'].includes(view.kind);
  const isBeta = start.version.includes('-');
  return (
    <>
      <FailureBanner failure={saving.failure} />
      <Setting words={['updates.title', 'updates.check', 'updates.page']}>
        <h3>{t('settings.about.version', { version: start.version })}</h3>
        {view && <State view={view} onChange={setView} />}
        <FailureBanner failure={checking.failure ?? view?.failure ?? null} />
        <div className="flex flex-wrap items-center gap-3">
          <Button
            busy={checking.busy || (view?.checking ?? false)}
            disabled={view?.found?.state === 'downloading'}
            onClick={() => {
              checking.run(async () => {
                setView(await call('updates.check'));
              });
            }}
          >
            {t('updates.check')}
          </Button>
          {view && view.checkedAt !== null && (
            <p className="text-[0.93rem] text-soft">
              {t('updates.checked', {
                date: exactly(new Date(view.checkedAt).toISOString(), language),
              })}
            </p>
          )}
        </div>
      </Setting>
      <Setting words={['updates.mode', ...MODES.map((mode) => `updates.mode.${mode}` as const)]}>
        <Choices legend={t('updates.mode')}>
          {MODES.map((mode) => (
            <Choice
              key={mode}
              type="radio"
              name="updates-mode"
              checked={updates.mode === mode}
              onChange={() => {
                change({ mode });
              }}
              label={t(`updates.mode.${mode}`)}
              help={t(
                mode === 'automatic' && isManaged
                  ? 'updates.mode.automatic.managed'
                  : `updates.mode.${mode}.help`,
              )}
            />
          ))}
        </Choices>
      </Setting>
      <Setting
        words={['updates.channel', ...CHANNELS.map((item) => `updates.channel.${item}` as const)]}
      >
        <Choices legend={t('updates.channel')}>
          {CHANNELS.map((channel) => (
            <Choice
              key={channel}
              type="radio"
              name="updates-channel"
              checked={updates.channel === channel}
              onChange={() => {
                change({ channel });
              }}
              label={t(`updates.channel.${channel}`)}
              help={t(
                channel === 'stable' && isBeta
                  ? 'updates.channel.stable.beta'
                  : `updates.channel.${channel}.help`,
              )}
            />
          ))}
        </Choices>
      </Setting>
    </>
  );
}

function State({
  view,
  onChange,
}: {
  view: UpdateView;
  onChange: (view: UpdateView) => void;
}): ReactNode {
  const { t, language, adopt } = useApp();
  const { busy, failure, run } = useAction();
  const [cancelling, setCancelling] = useState(false);
  const { found } = view;
  if (!found) return view.checkedAt !== null && !view.failure ? <p>{t('updates.none')}</p> : null;
  const { version, state } = found;
  const page = (
    <Button
      key="page"
      onClick={() => {
        run(async () => {
          await call('updates.page');
        });
      }}
    >
      {t('updates.page')}
    </Button>
  );
  const ignore = (
    <Button
      key="ignore"
      look="quiet"
      onClick={() => {
        run(async () => {
          adopt(await call('updates.ignore', { ignored: !found.ignored }));
        });
      }}
    >
      {t(found.ignored ? 'updates.unignore' : 'updates.ignore')}
    </Button>
  );
  const percent = Math.floor(found.progress * 100);
  return (
    <Banner
      tone="info"
      title={t(state === 'ready' ? 'updates.ready' : 'updates.found', { version })}
      actions={
        state === 'downloading' ? (
          <Button
            busy={cancelling}
            onClick={() => {
              setCancelling(true);
              call('updates.cancel')
                .then(onChange, () => undefined)
                .finally(() => {
                  setCancelling(false);
                });
            }}
          >
            {t('common.cancel')}
          </Button>
        ) : state === 'ready' ? (
          <>
            <Button
              look="main"
              busy={busy}
              onClick={() => {
                run(async () => {
                  await call('updates.restart');
                });
              }}
            >
              {t('updates.restart')}
            </Button>
            {ignore}
          </>
        ) : found.byHand ? (
          <>
            {page}
            {ignore}
          </>
        ) : (
          <>
            <Button
              look="main"
              busy={busy}
              onClick={() => {
                run(async () => {
                  onChange(await call('updates.download'));
                });
              }}
            >
              {found.size === null
                ? t('updates.download')
                : t('updates.download.size', { size: size(found.size, language) })}
            </Button>
            {ignore}
          </>
        )
      }
    >
      {state === 'ready' && <p>{t('updates.ready.text')}</p>}
      {state === 'downloading' && (
        <div className="flex items-center gap-3">
          <progress className="w-56" max={100} value={percent} aria-label={t('updates.progress')} />
          <span>{t('updates.percent', { percent })}</span>
        </div>
      )}
      {found.byHand && <ByHand kind={view.kind} version={version} />}
      {found.notes.trim() !== '' && (
        <details open>
          <summary className="cursor-pointer font-semibold">{t('updates.notes')}</summary>
          <p
            className="mt-2 max-h-40 overflow-y-auto break-words whitespace-pre-wrap select-text"
            tabIndex={0}
            role="region"
            aria-label={t('updates.notes')}
          >
            {found.notes}
          </p>
        </details>
      )}
      <FailureBanner failure={failure} />
    </Banner>
  );
}

/** What to type, for the systems that manage the files themselves. */
const commandsOf = (kind: UpdateView['kind'], version: string): string[] => {
  switch (kind) {
    case 'deb':
      return [`sudo apt install ./DoublePush-${version}-amd64.deb`];
    case 'rpm':
      return [
        `sudo dnf install ./DoublePush-${version}-x86_64.rpm`,
        `sudo zypper install --allow-unsigned-rpm ./DoublePush-${version}-x86_64.rpm`,
      ];
    case 'pacman':
      return [`sudo pacman -U ./DoublePush-${version}-x64.pkg.tar.zst`];
    case 'aur':
      return ['paru -S doublepush-bin', 'yay -S doublepush-bin'];
    default:
      return [];
  }
};

function ByHand({ kind, version }: { kind: UpdateView['kind']; version: string }): ReactNode {
  const { t } = useApp();
  const commands = commandsOf(kind, version);
  return (
    <div className="space-y-2">
      <p>{t(`updates.byHand.${kind}`)}</p>
      {commands.map((command) => (
        <p key={command} className="font-mono text-[0.93rem] break-all select-text">
          {command}
        </p>
      ))}
    </div>
  );
}
