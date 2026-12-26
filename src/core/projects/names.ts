import path from 'node:path';
import { DoublePushError } from '../errors';

const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i;

/** Whether Windows can hold a file of this name. */
export const isPossibleOnWindows = (file: string): boolean =>
  file
    .split('/')
    .every(
      (part) =>
        !/[<>:"|?*\\]/.test(part) &&
        !/\p{Cc}/u.test(part) &&
        !/[. ]$/.test(part) &&
        !RESERVED.test(part),
    );

/** Groups of names that are only one for a system that ignores case, or accents' encoding. */
export function sameNames(files: Iterable<string>, fold: (name: string) => string): string[][] {
  const groups = new Map<string, Set<string>>();
  for (const file of files) {
    // Two folders may collide as well, whatever they hold.
    const parts = file.split('/');
    for (let length = 1; length <= parts.length; length += 1) {
      const name = parts.slice(0, length).join('/');
      const key = fold(name);
      const group = groups.get(key);
      if (group) group.add(name);
      else groups.set(key, new Set([name]));
    }
  }
  const found = [...groups.values()].filter((group) => group.size > 1).map((group) => [...group]);
  // "A/x" and "a/x" say nothing more than "A" and "a".
  const parents = new Set(found.flat());
  return found.filter((group) => !group.every((name) => parents.has(path.posix.dirname(name))));
}

export const foldCase = (name: string): string => name.normalize('NFC').toLowerCase();

/** Files this system cannot create next to the others. Nothing for Linux. */
export function impossibleNames(files: readonly string[], platform: NodeJS.Platform): string[] {
  if (platform !== 'win32') return [];
  const impossible = new Set(files.filter((file) => !isPossibleOnWindows(file)));
  const taken = new Map<string, string>();
  for (const file of [...files].sort()) {
    if (impossible.has(file)) continue;
    const parts = file.split('/');
    const names = parts.map((_, at) => parts.slice(0, at + 1).join('/'));
    // The first one wins, and the other stays on the servers.
    if (names.some((name) => (taken.get(name.toLowerCase()) ?? name) !== name))
      impossible.add(file);
    else for (const name of names) taken.set(name.toLowerCase(), name);
  }
  return [...impossible];
}

/**
 * Names that Windows or macOS would read as ".git": a repository received from a server could
 * use them to bring its own settings and programs. Git refuses some of them, not on every system.
 */
export function assertSafeNames(files: Iterable<string>): void {
  for (const file of files)
    for (const part of file.split(/[/\\]/)) {
      const name = part
        .replace(/\p{Cf}/gu, '')
        .replace(/:.*$/, '')
        .replace(/[. ]+$/, '')
        .toLowerCase();
      if (name === '.git' || name === 'git~1' || (part !== '' && /^\.{1,2}$/.test(part)))
        throw new DoublePushError('unsafe-content', 'The repository holds a dangerous name.');
    }
}
