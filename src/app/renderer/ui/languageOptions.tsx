import type { ReactNode } from 'react';
import { LANGUAGE_CODES, LANGUAGES } from '../../../i18n';

/** Each language in its own words. */
export const LanguageOptions = (): ReactNode =>
  LANGUAGE_CODES.map((code) => (
    <option key={code} value={code} lang={code}>
      {LANGUAGES[code].name}
    </option>
  ));
