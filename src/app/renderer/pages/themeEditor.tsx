import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ThemeFile } from '../../shared/schema';
import { COLORS, contrastProblems, lookAlike, type ColorName } from '../../shared/theme';
import { useAction, useApp } from '../context';
import { Banner, Button, Choice, Choices, FailureBanner, Field, Icon } from '../ui';

/** `id`: undefined for a new theme. */
export type Draft = ThemeFile & { id: string | undefined };

const isColor = (text: string): boolean => /^#[0-9a-f]{6}$/i.test(text);

/** Every colour of a theme. The whole window shows the result until it is saved or left. */
export function ThemeEditor({ first, onClose }: { first: Draft; onClose: () => void }): ReactNode {
  const { t, language, settings, save, tryTheme } = useApp();
  const [name, setName] = useState(first.nom);
  const [mode, setMode] = useState(first.mode);
  const [texts, setTexts] = useState<Record<ColorName, string>>(first.couleurs);
  // While a code is being typed, the last valid one stays on the screen.
  const [colors, setColors] = useState<Record<ColorName, string>>(first.couleurs);
  const { busy, failure, run } = useAction();

  const theme = useMemo<ThemeFile>(
    () => ({ nom: first.nom, mode, couleurs: colors }),
    [first.nom, mode, colors],
  );
  useEffect(() => {
    tryTheme(theme);
  }, [theme, tryTheme]);
  useEffect(
    () => () => {
      tryTheme(null);
    },
    [tryTheme],
  );

  const change = (color: ColorName, text: string): void => {
    setTexts((current) => ({ ...current, [color]: text }));
    if (isColor(text)) setColors((current) => ({ ...current, [color]: text }));
  };
  const problems = contrastProblems(colors);
  const isValid = COLORS.every((color) => isColor(texts[color]));
  const ratio = (value: number): string =>
    // Rounded down: 4.49 must not be shown as the 4.5 that is asked for.
    `${(Math.floor(value * 10) / 10).toLocaleString(language)}:1`;

  return (
    <form
      className="space-y-5 rounded-box border border-line bg-surface p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isValid) return;
        run(async () => {
          const id = first.id ?? crypto.randomUUID();
          const next = { id, nom: name.trim(), mode, couleurs: colors };
          const { customThemes } = settings;
          await save({
            theme: id,
            customThemes:
              first.id === undefined
                ? [...customThemes, next]
                : customThemes.map((item) => (item.id === id ? next : item)),
          });
          onClose();
        });
      }}
    >
      <div className="space-y-1">
        <h3>{t(first.id === undefined ? 'theme.create' : 'theme.edit')}</h3>
        <p className="text-soft">{t('theme.editing')}</p>
      </div>
      <Field label={t('theme.name')}>
        {(props) => (
          <input
            {...props}
            autoFocus
            required
            maxLength={60}
            pattern=".*\S.*"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        )}
      </Field>
      <Choices legend={t('theme.mode')}>
        <div className="flex gap-6">
          {(['sombre', 'clair'] as const).map((item) => (
            <Choice
              key={item}
              type="radio"
              name="theme-mode"
              checked={mode === item}
              onChange={() => {
                setMode(item);
              }}
              label={t(`theme.mode.${item}`)}
            />
          ))}
        </div>
      </Choices>
      <ul className="grid gap-x-8 gap-y-3 min-[860px]:grid-cols-2">
        {COLORS.map((color) => {
          const label = t(`theme.color.${color}`);
          const valid = isColor(texts[color]);
          return (
            <li key={color} className="flex flex-wrap items-center gap-3">
              <span className="min-w-0 flex-1">{label}</span>
              <input
                type="color"
                aria-label={t('theme.pick', { color: label })}
                value={colors[color].toLowerCase()}
                onChange={(event) => {
                  change(color, event.target.value.toUpperCase());
                }}
                className="h-9 w-12 rounded-dp border border-edge bg-surface p-1"
              />
              <input
                aria-label={t('theme.hex', { color: label })}
                aria-invalid={valid ? undefined : true}
                aria-describedby={valid ? undefined : `invalid-${color}`}
                maxLength={7}
                spellCheck={false}
                value={texts[color]}
                onChange={(event) => {
                  change(color, event.target.value);
                }}
                className="w-28 rounded-dp border border-edge bg-surface px-3 py-1.5 font-mono"
              />
              {!valid && (
                <p id={`invalid-${color}`} className="w-full text-[0.93rem] text-danger">
                  {t('theme.invalid')}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <div role="status" className="space-y-4">
        {problems.length === 0 ? (
          <p className="flex items-center gap-2">
            <Icon name="check" className="text-success" />
            {t('theme.contrast.ok')}
          </p>
        ) : (
          <Banner title={t('theme.contrast', { count: problems.length })}>
            <ul className="list-disc pl-5">
              {problems.map((problem) => (
                <li key={`${problem.text} ${problem.ground}`}>
                  {t('theme.contrast.pair', {
                    text: t(`theme.color.${problem.text}`),
                    ground: t(`theme.color.${problem.ground}`),
                    ratio: ratio(problem.ratio),
                    minimum: ratio(problem.minimum),
                  })}
                </li>
              ))}
            </ul>
          </Banner>
        )}
        {lookAlike(colors.public, colors.prive) && (
          <Banner>
            <p>{t('theme.alike')}</p>
          </Banner>
        )}
      </div>
      <FailureBanner failure={failure} />
      <div className="flex flex-wrap gap-3">
        <Button look="main" type="submit" busy={busy} disabled={!isValid}>
          {t('common.save')}
        </Button>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}
