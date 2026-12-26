import { createContext, use, type ReactNode } from 'react';
import type { PluralKey, TextKey } from '../../../i18n';
import { useApp } from '../context';

/** What is typed in the search field of the settings. '' shows everything. */
export const SearchContext = createContext('');

/** Without accents or capitals: "theme" finds "Thème". */
const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** One setting, found by any of its texts. */
export function Setting({
  words,
  children,
}: {
  words: readonly (TextKey | PluralKey)[];
  children: ReactNode;
}): ReactNode {
  const { t } = useApp();
  const wanted = plain(use(SearchContext)).split(/\s+/);
  const text = plain(words.map((key) => t(key)).join(' '));
  if (!wanted.every((word) => text.includes(word))) return null;
  return (
    <div data-setting="" className="space-y-4">
      {children}
    </div>
  );
}
