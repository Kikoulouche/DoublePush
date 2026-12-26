import en from './en.json';
import fr from './fr.json';

export type Language = 'fr' | 'en';
export type TextKey = keyof typeof fr;

/** A text whose form depends on a number is written twice in the files: ".one" and ".other". */
type Plural<K> = K extends `${infer Base}.one` ? Base : never;
export type PluralKey = Plural<TextKey>;

export type Values = Readonly<Record<string, string | number>>;

const FILES: Record<Language, Readonly<Record<string, string>>> = { fr, en };

/** To add a language: copy en.json, translate it, and declare it here. See docs. */
export function translate(
  language: Language,
  key: TextKey | PluralKey,
  values: Values = {},
): string {
  const texts = FILES[language];
  let name: string = key;
  if (!(name in texts) && typeof values['count'] === 'number')
    name = `${key}.${new Intl.PluralRules(language).select(values['count'])}`;
  // French has a third form, for millions, that these texts do not need.
  const text = texts[name] ?? texts[`${key}.other`] ?? key;
  return text.replace(/\{(\w+)\}/g, (whole, field: string) => {
    const value = values[field];
    if (value === undefined) return whole;
    return typeof value === 'number' ? value.toLocaleString(language) : value;
  });
}

/** For keys built from a code: an unknown one gives the code itself. */
export const hasText = (key: string): key is TextKey => key in fr;
