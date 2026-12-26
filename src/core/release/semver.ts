/** A version number as semver.org defines it, with the "v" many projects put before it. */
export interface Version {
  prefix: string;
  major: number;
  minor: number;
  patch: number;
  /** "beta.1" in 1.0.0-beta.1. Empty for a final version. */
  prerelease: string;
}

const NUMBER = '(0|[1-9]\\d{0,8})';
const IDENTIFIER = '(?:0|[1-9]\\d{0,8}|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const VERSION = new RegExp(
  `^(v?)${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-(${IDENTIFIER}(?:\\.${IDENTIFIER})*))?$`,
);

export function parseVersion(text: string): Version | undefined {
  if (text.length > 60) return undefined;
  const [, prefix = '', major, minor, patch, prerelease = ''] = VERSION.exec(text) ?? [];
  if (major === undefined) return undefined;
  // A name Git refuses for a reference.
  if (prerelease.endsWith('.lock')) return undefined;
  return { prefix, major: +major, minor: Number(minor), patch: Number(patch), prerelease };
}

export const formatVersion = ({ prefix, major, minor, patch, prerelease }: Version): string =>
  `${prefix}${major}.${minor}.${patch}${prerelease === '' ? '' : `-${prerelease}`}`;

/** Negative when `a` comes first. */
export function compareVersions(a: Version, b: Version): number {
  const numbers = a.major - b.major || a.minor - b.minor || a.patch - b.patch;
  if (numbers !== 0 || a.prerelease === b.prerelease) return numbers;
  // 1.0.0-beta comes before 1.0.0.
  if (a.prerelease === '') return 1;
  if (b.prerelease === '') return -1;
  const [left, right] = [a.prerelease.split('.'), b.prerelease.split('.')];
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const [x, y] = [left[at], right[at]];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const [isX, isY] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (isX && isY) return Number(x) - Number(y);
    if (isX !== isY) return isX ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export type Step = 'major' | 'minor' | 'patch';

export function nextVersion(version: Version, step: Step): Version {
  const { prefix, major, minor, patch } = version;
  // The final version of 1.0.0-beta.1 is 1.0.0.
  if (version.prerelease !== '' && step === 'patch') return { ...version, prerelease: '' };
  const next = { prefix, major, minor, patch, prerelease: '' };
  if (step === 'major') return { ...next, major: major + 1, minor: 0, patch: 0 };
  if (step === 'minor') return { ...next, minor: minor + 1, patch: 0 };
  return { ...next, patch: patch + 1 };
}

export interface Change {
  kind: 'breaking' | 'feature' | 'fix' | 'other';
  text: string;
}

/** Reads "feat(cart): add a button" (conventionalcommits.org), or any other subject. */
export function readChange(subject: string, body = ''): Change {
  const [, type = '', , mark = '', text = ''] =
    /^(\w+)(\([^)]*\))?(!?):\s+(.+)$/.exec(subject) ?? [];
  if (text === '') return { kind: 'other', text: subject };
  const kind = type.toLowerCase();
  if (mark === '!' || /^BREAKING[ -]CHANGE: /m.test(body)) return { kind: 'breaking', text };
  if (kind === 'feat') return { kind: 'feature', text };
  if (kind === 'fix') return { kind: 'fix', text };
  return { kind: 'other', text };
}

/** Before 1.0.0, anything may change: a break only moves the second number. */
export function suggestedStep(changes: readonly Change[], from: Version): Step {
  if (changes.some(({ kind }) => kind === 'breaking')) return from.major === 0 ? 'minor' : 'major';
  return changes.some(({ kind }) => kind === 'feature') ? 'minor' : 'patch';
}
