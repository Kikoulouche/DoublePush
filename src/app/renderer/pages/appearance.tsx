import type { ReactNode } from 'react';
import themes from '../../../../charte/themes.json';
import type { Settings } from '../../shared/contract';
import { useAction, useApp } from '../context';
import { Choice, Choices, FailureBanner, Field } from '../ui';

const THEMES = ['petrole', 'brume', 'contraste'] as const;

/** Language and theme. Each choice applies at once. */
export function LanguageAndTheme(): ReactNode {
  const { t, settings, save } = useApp();
  const { failure, run } = useAction();
  const change = (next: Partial<Settings>): void => {
    run(() => save(next));
  };
  return (
    <div className="space-y-6">
      <FailureBanner failure={failure} />
      <Field label={t('settings.language')}>
        {(props) => (
          <select
            {...props}
            className={`${props.className} max-w-xs`}
            value={settings.language}
            onChange={(event) => {
              change({ language: event.target.value as Settings['language'] });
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
      <Choices legend={t('settings.theme')}>
        <div className="grid gap-4 min-[620px]:grid-cols-3">
          {THEMES.map((name) => (
            <label
              key={name}
              className={`cursor-pointer overflow-hidden rounded-[10px] border ${settings.theme === name ? 'border-accent' : 'border-line'}`}
            >
              <ThemeSample name={name} />
              <span className="flex items-center gap-2.5 px-3 py-2">
                <input
                  type="radio"
                  name="theme"
                  checked={settings.theme === name}
                  onChange={() => {
                    change({ theme: name });
                  }}
                />
                {t(`settings.theme.${name}`)}
              </span>
            </label>
          ))}
        </div>
        <Choice
          type="radio"
          name="theme"
          checked={settings.theme === 'system'}
          onChange={() => {
            change({ theme: 'system' });
          }}
          label={t('settings.theme.system')}
        />
      </Choices>
    </div>
  );
}

/** The two lanes in the colours of a theme. */
function ThemeSample({ name }: { name: (typeof THEMES)[number] }): ReactNode {
  const { couleurs } = themes[name];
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
