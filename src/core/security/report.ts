import { hasText, translate, type Language } from '../../i18n';
import type { Finding } from './findings';

/** Where the private content is, in plain words. */
export function describePlace({ place }: Finding, language: Language): string {
  if (place.kind === 'file')
    return place.line === undefined
      ? place.path
      : translate(language, 'place.fileLine', { path: place.path, line: String(place.line) });
  const values = Object.fromEntries(
    Object.entries(place).map(([name, value]) => [name, String(value)]),
  );
  return translate(language, `place.${place.kind}`, values);
}

export function describeRule(rule: string, language: Language): string {
  const key = `rule.${rule}`;
  return hasText(key) ? translate(language, key) : rule;
}

/** Why it is refused, without ever showing the value. */
export function describeReason(finding: Finding, language: Language): string {
  const { barrier, source } = finding;
  if (barrier === 'forbidden-file')
    return translate(language, 'finding.forbidden', { rule: finding.rule });
  if (barrier === 'tracked-but-ignored') return translate(language, 'finding.ignored');
  const rule = describeRule(finding.rule, language);
  return source === undefined ? rule : translate(language, 'finding.fromEnv', { rule, source });
}

/** Control characters of a file name must not reach the terminal. */
const printable = (text: string): string => text.replace(/\p{Cc}/gu, '?');

export function formatFindings(findings: readonly Finding[], language: Language): string {
  const lines = findings.map((finding) => {
    const { place } = finding;
    const commit = 'commit' in place && place.commit ? ` [${place.commit.slice(0, 7)}]` : '';
    return printable(
      `  - ${describePlace(finding, language)}${commit} — ${describeReason(finding, language)}`,
    );
  });
  return [translate(language, 'finding.title'), ...lines].join('\n');
}

export const formatFailure = (reason: string, language: Language): string =>
  `${translate(language, 'finding.failed')}\n  ${printable(reason)}`;

/** The online history holds secrets, and the user has not dealt with them yet. */
export const formatHold = (language: Language): string => translate(language, 'finding.hold');
