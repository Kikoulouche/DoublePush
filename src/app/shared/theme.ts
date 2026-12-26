import themes from '../../../charte/themes.json';
import type { CustomTheme, ThemeFile } from './schema';

// Without zod, like everything the page runs: its policy forbids the code zod would generate.

/** The colours of a theme, under the names of the brand guide. */
export const COLORS = [
  'fond',
  'surface',
  'surface-2',
  'bordure',
  'separateur',
  'texte',
  'texte-doux',
  'public',
  'public-fond',
  'prive',
  'prive-fond',
  'danger',
  'danger-fond',
  'succes',
  'accent',
  'sur-accent',
  'focus',
] as const;
export type ColorName = (typeof COLORS)[number];
export type Colors = Record<ColorName, string>;

export const BUILT_IN = ['petrole', 'brume', 'contraste'] as const;
export type BuiltIn = (typeof BUILT_IN)[number];

export const builtIn = (name: BuiltIn): ThemeFile => themes[name] as ThemeFile;

/** The theme with this name or identifier. A custom theme that is gone gives the default one. */
export function themeOf(
  choice: string,
  system: BuiltIn,
  custom: readonly CustomTheme[],
): ThemeFile {
  if (choice === 'system') return builtIn(system);
  const known = BUILT_IN.find((name) => name === choice);
  return known ? builtIn(known) : (custom.find(({ id }) => id === choice) ?? builtIn(system));
}

// --- Contrast ---------------------------------------------------------------------------------

const channels = (value: string): [number, number, number] => {
  const at = (index: number): number => parseInt(value.slice(index, index + 2), 16) / 255;
  return [at(1), at(3), at(5)];
};

function luminance(value: string): number {
  const [r, g, b] = channels(value).map((part) =>
    part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4,
  ) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** From 1 (the same colour) to 21, as WCAG defines it. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Hue in degrees. undefined for a grey. */
function hue(value: string): number | undefined {
  const [r, g, b] = channels(value);
  const maximum = Math.max(r, g, b);
  const range = maximum - Math.min(r, g, b);
  if (range < 0.08) return undefined;
  const turn =
    maximum === r
      ? ((g - b) / range + 6) % 6
      : maximum === g
        ? (b - r) / range + 2
        : (r - g) / range + 4;
  return turn * 60;
}

/** Both colours tell where a file goes: they must not be taken for each other. */
export function lookAlike(a: string, b: string): boolean {
  const [x, y] = [hue(a), hue(b)];
  if (x === undefined && y === undefined) return contrast(a, b) < 3;
  if (x === undefined || y === undefined) return false;
  const gap = Math.abs(x - y);
  return Math.min(gap, 360 - gap) < 30;
}

const GROUNDS = ['fond', 'surface', 'surface-2'] as const;
const TEXTS = ['texte', 'texte-doux', 'public', 'prive', 'danger', 'succes'] as const;

/** What the interface puts on what, and the contrast WCAG AA asks for. */
const PAIRS: readonly [ColorName, ColorName, number][] = [
  ...GROUNDS.flatMap((ground) => TEXTS.map((text) => [text, ground, 4.5] as const)),
  ['public', 'public-fond', 4.5],
  ['prive', 'prive-fond', 4.5],
  ['texte', 'danger-fond', 4.5],
  ['sur-accent', 'accent', 4.5],
  ...GROUNDS.map((ground) => ['focus', ground, 3] as const),
  // The outline of a field: never drawn on the third ground.
  ['bordure', 'fond', 3],
  ['bordure', 'surface', 3],
].map(([text, ground, minimum]) => [text, ground, minimum] as [ColorName, ColorName, number]);

export interface ContrastProblem {
  text: ColorName;
  ground: ColorName;
  ratio: number;
  minimum: number;
}

export const contrastProblems = (colors: Colors): ContrastProblem[] =>
  PAIRS.map(([text, ground, minimum]) => ({
    text,
    ground,
    minimum,
    ratio: contrast(colors[text], colors[ground]),
  })).filter(({ ratio, minimum }) => ratio < minimum);
