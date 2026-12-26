import { useState, type ReactNode } from 'react';
import {
  combination,
  conflictOf,
  SHORTCUT_ACTIONS,
  shortcutProblem,
  type ShortcutAction,
} from '../../shared/shortcuts';
import { useAction, useApp } from '../context';
import { Button, FailureBanner } from '../ui';
import { Setting } from './search';

export function ShortcutSettings(): ReactNode {
  const { t } = useApp();
  return (
    <>
      <p className="text-soft">{t('shortcuts.help')}</p>
      <div>
        {SHORTCUT_ACTIONS.map((action) => (
          <Setting
            key={action}
            words={[`shortcuts.action.${action}`, 'settings.section.shortcuts']}
          >
            <ShortcutRow action={action} />
          </Setting>
        ))}
      </div>
    </>
  );
}

function ShortcutRow({ action }: { action: ShortcutAction }): ReactNode {
  const { t, settings, save } = useApp();
  const { shortcuts } = settings;
  const [recording, setRecording] = useState(false);
  /** Keys that were pressed and cannot simply be saved. */
  const [refused, setRefused] = useState<string>();
  const { failure, run } = useAction();
  const label = t(`shortcuts.action.${action}`);
  const keys = shortcuts[action];
  const problem = refused === undefined ? undefined : shortcutProblem(refused);
  const other = refused === undefined ? undefined : conflictOf(shortcuts, action, refused);

  const set = (next: string, freed?: ShortcutAction): void => {
    setRefused(undefined);
    run(() =>
      save({
        shortcuts: {
          ...shortcuts,
          ...(freed === undefined ? {} : { [freed]: '' }),
          [action]: next,
        },
      }),
    );
  };
  return (
    <div className="space-y-2 border-b border-line py-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1">{label}</span>
        <button
          type="button"
          aria-label={
            recording
              ? undefined
              : `${t('shortcuts.change', { action: label })}, ${keys || t('shortcuts.none')}`
          }
          onClick={() => {
            setRefused(undefined);
            setRecording(true);
          }}
          onBlur={() => {
            setRecording(false);
          }}
          onKeyDown={(event) => {
            if (!recording) return;
            // Tab and Escape leave, as everywhere else.
            if (event.key === 'Tab') return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') {
              setRecording(false);
              return;
            }
            const pressed = combination(event);
            if (pressed === undefined) return;
            setRecording(false);
            if (shortcutProblem(pressed) || conflictOf(shortcuts, action, pressed))
              setRefused(pressed);
            else set(pressed);
          }}
          className={`min-w-40 rounded-dp border px-3 py-1.5 font-mono text-[0.93rem] ${recording ? 'border-accent' : 'border-edge'}`}
        >
          {recording ? t('shortcuts.press') : keys || t('shortcuts.none')}
        </button>
        <Button
          disabled={keys === ''}
          aria-label={t('shortcuts.remove', { action: label })}
          onClick={() => {
            set('');
          }}
        >
          {t('common.delete')}
        </Button>
      </div>
      <div role="status">
        {refused !== undefined && (
          <div className="flex flex-wrap items-center gap-3 text-danger">
            <p>
              {problem === 'needs-modifier' && t('shortcuts.needs-modifier')}
              {problem === 'reserved' && t('shortcuts.reserved', { keys: refused })}
              {!problem &&
                other &&
                t('shortcuts.conflict', { keys: refused, action: t(`shortcuts.action.${other}`) })}
            </p>
            {!problem && other && (
              <Button
                onClick={() => {
                  set(refused, other);
                }}
              >
                {t('shortcuts.replace')}
              </Button>
            )}
          </div>
        )}
      </div>
      <FailureBanner failure={failure} />
    </div>
  );
}
