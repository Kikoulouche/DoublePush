/** The languages of DoublePush. To add one, see docs/languages.md. */
export const LANGUAGES = {
  fr: { name: 'Français', inEnglish: 'French' },
  en: { name: 'English', inEnglish: 'English' },
} as const;

export type Language = keyof typeof LANGUAGES;
export const LANGUAGE_CODES = Object.keys(LANGUAGES) as Language[];

/** For the language of a system, such as "fr-CA". English when DoublePush does not have it. */
export const closestLanguage = (tag: string | undefined): Language =>
  LANGUAGE_CODES.find((code) => tag?.toLowerCase().split(/[-_]/)[0] === code) ?? 'en';
