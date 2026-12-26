import type { Language } from '../../../i18n';

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
];

/** "3 hours ago" for the last week, a date before that. */
export function when(at: string, language: Language, now = Date.now()): string {
  const seconds = (new Date(at).getTime() - now) / 1000;
  if (seconds < -7 * 86_400)
    return new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(at));
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  for (const [unit, size] of UNITS)
    if (seconds <= -size) return format.format(Math.ceil(seconds / size), unit);
  return format.format(0, 'second');
}

export const exactly = (at: string, language: Language): string =>
  new Intl.DateTimeFormat(language, { dateStyle: 'long', timeStyle: 'short' }).format(new Date(at));

export function size(bytes: number, language: Language): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;
  const at = Math.min(units.length - 1, bytes < 1 ? 0 : Math.floor(Math.log10(bytes) / 3));
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit: units[at] ?? 'byte',
    // The short form of a byte is not a plural in English: "3 byte".
    unitDisplay: at === 0 ? 'long' : 'short',
    maximumFractionDigits: 1,
  }).format(bytes / 1000 ** at);
}

/** An address that is neither HTTPS nor SSH needs an explicit agreement. */
export const isInsecure = (address: string): boolean =>
  address.trim() !== '' &&
  !/^(https|ssh):\/\//i.test(address.trim()) &&
  !/^[^/\\:\s]+@[^/\\:\s]+:/.test(address.trim());
