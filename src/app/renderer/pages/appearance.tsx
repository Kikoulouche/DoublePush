import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Settings, SettingsChange, ThemeFile } from '../../shared/schema';
import { COLUMNS, type Column } from '../../shared/settings';
import { BUILT_IN, builtIn, themeOf } from '../../shared/theme';
import { call } from '../api';
import { useAction, useApp } from '../context';
import { Button, Choice, Choices, Dialog, FailureBanner, Field } from '../ui';
import { Setting } from './search';
import { ThemeEditor, type Draft } from './themeEditor';

function LanguageChoice(): ReactNode {
  const { t, settings, save } = useApp();
  const { failure, run } = useAction();
  return (
    <>
      <FailureBanner failure={failure} />
      <Field label={t('settings.language')}>
        {(props) => (
          <select
            {...props}
            className={`${props.className} max-w-xs`}
            value={settings.language}
            onChange={(event) => {
              const language = event.target.value as Settings['language'];
              run(() => save({ language }));
            }}
          >
            <option value="system">{t('settings.language.system')}</option>
            <option value="fr" lang="fr">
              Français
            </option>
            <option value="en" lang="en">
              English
            </option>
          </select>
        )}
      </Field>
    </>
  );
}

function ThemeChoice(): ReactNode {
  const { t, settings, save } = useApp();
  const { failure, run } = useAction();
  const { theme: chosen, customThemes } = settings;
  const themes = [
    ...BUILT_IN.map((name) => ({
      key: name,
      name: t(`settings.theme.${name}`),
      theme: builtIn(name),
    })),
    ...customThemes.map((theme) => ({ key: theme.id, name: theme.nom, theme: theme })),
  ];
  const choose = (theme: string): void => {
    run(() => save({ theme }));
  };
  return (
    <>
      <FailureBanner failure={failure} />
      <Choices legend={t('settings.theme')}>
        <div className="grid gap-4 min-[620px]:grid-cols-3">
          {themes.map(({ key, name, theme }) => (
            <label
              key={key}
              className={`cursor-pointer overflow-hidden rounded-box border ${chosen === key ? 'border-accent' : 'border-line'}`}
            >
              <ThemeSample theme={theme} />
              <span className="flex items-center gap-2.5 px-3 py-2">
                <input
                  type="radio"
                  name="theme"
                  checked={chosen === key}
                  onChange={() => {
                    choose(key);
                  }}
                />
                <span className="min-w-0 break-words">{name}</span>
              </span>
            </label>
          ))}
        </div>
        <Choice
          type="radio"
          name="theme"
          checked={chosen === 'system'}
          onChange={() => {
            choose('system');
          }}
          label={t('settings.theme.system')}
        />
      </Choices>
    </>
  );
}

/** Language and theme, for the first start. Each choice applies at once. */
export function LanguageAndTheme(): ReactNode {
  return (
    <div className="space-y-6">
      <LanguageChoice />
      <ThemeChoice />
    </div>
  );
}

/** The two lanes in the colours of a theme. */
function ThemeSample({ theme }: { theme: ThemeFile }): ReactNode {
  const { couleurs } = theme;
  const lane = (title: string, text: string, lines: number): ReactNode => (
    <span
      className="flex flex-1 flex-col gap-1.5 rounded-[6px] p-2"
      style={{ background: couleurs.surface, border: `1px solid ${couleurs.separateur}` }}
    >
      <span className="h-2.5 rounded-[3px]" style={{ background: title }} />
      {Array.from({ length: lines }, (_, index) => (
        <span
          key={index}
          className="h-1 w-3/4 rounded-full"
          style={{ background: index > 1 ? text : couleurs['texte-doux'] }}
        />
      ))}
    </span>
  );
  return (
    <span aria-hidden="true" className="flex gap-2 p-3" style={{ background: couleurs.fond }}>
      {lane(couleurs.prive, couleurs.prive, 4)}
      {lane(couleurs.public, couleurs.public, 2)}
    </span>
  );
}

function OwnThemes(): ReactNode {
  const { t, settings, save, announce } = useApp();
  const { customThemes, theme: chosen } = settings;
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState<{ id: string; nom: string }>();
  const { busy, failure, run } = useAction();

  if (draft)
    return (
      <ThemeEditor
        first={draft}
        onClose={() => {
          setDraft(undefined);
        }}
      />
    );
  const create = (): void => {
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const { mode, couleurs } = themeOf(chosen, dark ? 'petrole' : 'brume', customThemes);
    setDraft({ id: undefined, nom: t('theme.name.default'), mode, couleurs });
  };
  return (
    <div className="space-y-4">
      <h3>{t('theme.own')}</h3>
      {customThemes.length === 0 && <p className="text-soft">{t('theme.none')}</p>}
      <ul className="divide-y divide-line">
        {customThemes.map(({ id, ...theme }) => (
          <li key={id} className="flex flex-wrap items-center gap-3 py-2">
            <span className="min-w-0 break-words">{theme.nom}</span>
            <span className="ml-auto flex flex-wrap gap-3">
              <Button
                aria-label={`${t('common.edit')} : ${theme.nom}`}
                onClick={() => {
                  setDraft({ id, ...theme });
                }}
              >
                {t('common.edit')}
              </Button>
              <Button
                aria-label={`${t('theme.export')} : ${theme.nom}`}
                onClick={() => {
                  run(async () => {
                    if (await call('theme.export', theme)) announce(t('theme.exported'));
                  });
                }}
              >
                {t('theme.export')}
              </Button>
              <Button
                look="danger"
                aria-label={`${t('common.delete')} : ${theme.nom}`}
                onClick={() => {
                  setDeleting({ id, nom: theme.nom });
                }}
              >
                {t('common.delete')}
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <FailureBanner failure={failure} />
      <div className="flex flex-wrap gap-3">
        <Button icon="plus" onClick={create}>
          {t('theme.create')}
        </Button>
        <Button
          busy={busy}
          onClick={() => {
            run(async () => {
              const theme = await call('theme.import');
              if (!theme) return;
              const id = crypto.randomUUID();
              await save({ customThemes: [...customThemes, { id, ...theme }], theme: id });
              announce(t('theme.imported', { name: theme.nom }));
            });
          }}
        >
          {t('theme.import')}
        </Button>
      </div>
      {deleting && (
        <Dialog
          title={t('theme.delete.title', { name: deleting.nom })}
          confirm={t('common.delete')}
          look="danger"
          busy={busy}
          onClose={() => {
            setDeleting(undefined);
          }}
          onConfirm={() => {
            run(async () => {
              const rest = customThemes.filter(({ id }) => id !== deleting.id);
              const next: SettingsChange = { customThemes: rest };
              if (chosen === deleting.id) next.theme = 'system';
              await save(next);
              setDeleting(undefined);
            });
          }}
        >
          <p>{t('theme.delete.text')}</p>
        </Dialog>
      )}
    </div>
  );
}

const OPTIONS = {
  font: ['plex', 'system', 'mono'],
  textSize: ['normal', 'large', 'larger'],
  density: ['comfortable', 'compact'],
  corners: ['square', 'normal', 'round'],
  motion: ['system', 'none'],
  sidebar: ['left', 'right'],
} as const;

export function AppearanceSettings(): ReactNode {
  const { t, settings, save } = useApp();
  const { failure, run } = useAction();
  const change = (next: SettingsChange): void => {
    run(() => save(next));
  };
  return (
    <>
      <FailureBanner failure={failure} />
      <Setting words={['settings.language', 'settings.language.system']}>
        <LanguageChoice />
      </Setting>
      <Setting
        words={[
          'settings.theme',
          'settings.theme.petrole',
          'settings.theme.brume',
          'settings.theme.contraste',
          'theme.own',
          'theme.create',
          'theme.import',
          'theme.export',
        ]}
      >
        <ThemeChoice />
        <OwnThemes />
      </Setting>
      {(Object.keys(OPTIONS) as (keyof typeof OPTIONS)[]).map((key) => (
        <Setting key={key} words={[`settings.${key}`]}>
          <Choices legend={t(`settings.${key}`)}>
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              {OPTIONS[key].map((item) => (
                <Choice
                  key={item}
                  type="radio"
                  name={key}
                  checked={settings[key] === item}
                  onChange={() => {
                    change({ [key]: item });
                  }}
                  label={t(`settings.${key}.${item}` as 'settings.font.plex')}
                />
              ))}
            </div>
          </Choices>
        </Setting>
      ))}
      <Setting words={['settings.layout', 'settings.layout.list', 'settings.layout.cards']}>
        <Choices legend={t('settings.layout')}>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {(['list', 'cards'] as const).map((item) => (
              <Choice
                key={item}
                type="radio"
                name="layout"
                checked={settings.projectsLayout === item}
                onChange={() => {
                  change({ projectsLayout: item });
                }}
                label={t(`settings.layout.${item}`)}
              />
            ))}
          </div>
        </Choices>
      </Setting>
      <Setting words={['settings.columns', 'settings.columns.help']}>
        <ColumnsChoice
          value={settings.columns}
          onChange={(columns) => {
            change({ columns });
          }}
        />
      </Setting>
      <Setting words={['settings.mode', 'settings.mode.simple', 'settings.mode.advanced']}>
        <Choices legend={t('settings.mode')}>
          {(['simple', 'advanced'] as const).map((item) => (
            <Choice
              key={item}
              type="radio"
              name="mode"
              checked={settings.mode === item}
              onChange={() => {
                change({ mode: item });
              }}
              label={t(`settings.mode.${item}`)}
              help={t(`settings.mode.${item}.help`)}
            />
          ))}
        </Choices>
      </Setting>
    </>
  );
}

function ColumnsChoice({
  value,
  onChange,
}: {
  value: readonly Column[];
  onChange: (value: Column[]) => void;
}): ReactNode {
  const { t } = useApp();
  const list = useRef<HTMLUListElement>(null);
  const moved = useRef<string | undefined>(undefined);
  // A line that moves loses the focus: gives it back, to move it again.
  useLayoutEffect(() => {
    if (moved.current === undefined) return;
    const [column = '', way = ''] = moved.current.split(' ');
    moved.current = undefined;
    const find = (name: string): HTMLButtonElement | null | undefined =>
      list.current?.querySelector(`button[data-move="${column} ${name}"]:not(:disabled)`);
    (find(way) ?? find(way === 'up' ? 'down' : 'up'))?.focus();
  }, [value]);
  const move = (column: Column, way: 'up' | 'down'): void => {
    const at = value.indexOf(column);
    const next = value.filter((item) => item !== column);
    next.splice(way === 'up' ? at - 1 : at + 1, 0, column);
    moved.current = `${column} ${way}`;
    onChange(next);
  };
  return (
    <Choices legend={t('settings.columns')}>
      <p className="text-[0.93rem] text-soft">{t('settings.columns.help')}</p>
      <ul ref={list} className="max-w-md divide-y divide-line">
        {[...value, ...COLUMNS.filter((item) => !value.includes(item))].map((column) => {
          const at = value.indexOf(column);
          const name = t(`settings.column.${column}`);
          return (
            <li key={column} className="flex items-center gap-3 py-1.5">
              <Choice
                type="checkbox"
                checked={at !== -1}
                onChange={(checked) => {
                  onChange(checked ? [...value, column] : value.filter((item) => item !== column));
                }}
                label={name}
              />
              {at !== -1 && (
                <span className="ml-auto flex gap-2">
                  {(['up', 'down'] as const).map((way) => (
                    <Button
                      key={way}
                      icon={way}
                      data-move={`${column} ${way}`}
                      aria-label={t(`common.${way}`, { name })}
                      disabled={way === 'up' ? at === 0 : at === value.length - 1}
                      onClick={() => {
                        move(column, way);
                      }}
                    />
                  ))}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </Choices>
  );
}
