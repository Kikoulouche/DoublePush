/** What a shortcut can do, with the keys it has at first. '' means none. */
export const DEFAULT_SHORTCUTS = {
  projects: 'Ctrl+1',
  journal: 'Ctrl+2',
  settings: 'Ctrl+,',
  add: 'Ctrl+N',
  search: 'Ctrl+F',
  refresh: 'F5',
  send: 'Ctrl+Enter',
  receive: 'Ctrl+D',
  folder: 'Ctrl+O',
  editor: 'Ctrl+E',
  terminal: 'Ctrl+T',
} as const;

export type ShortcutAction = keyof typeof DEFAULT_SHORTCUTS;
export type Shortcuts = Record<ShortcutAction, string>;
export const SHORTCUT_ACTIONS = Object.keys(DEFAULT_SHORTCUTS) as ShortcutAction[];

export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const LONE = ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Process'];

/** "Ctrl+Shift+S". undefined while only Ctrl, Shift or Alt are held. */
export function combination(press: KeyPress): string | undefined {
  if (LONE.includes(press.key) || press.key === 'Unidentified') return undefined;
  // On a French keyboard the "1" key gives "&": the digit is what is written on it.
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(press.code)?.[1];
  const key =
    digit ??
    (press.key === ' ' ? 'Space' : press.key.length === 1 ? press.key.toUpperCase() : press.key);
  return [
    press.ctrlKey ? 'Ctrl' : '',
    press.altKey ? 'Alt' : '',
    press.shiftKey ? 'Shift' : '',
    press.metaKey ? 'Meta' : '',
    key,
  ]
    .filter((part) => part !== '')
    .join('+');
}

/** Copying, undoing, or leaving must always work. */
const TAKEN = ['A', 'C', 'V', 'X', 'Y', 'Z', 'Shift+Z', 'Shift+V', 'Q', 'W'].map(
  (key) => `Ctrl+${key}`,
);

export type ShortcutProblem = 'needs-modifier' | 'reserved';

/** Why these keys cannot be a shortcut at all. */
export function shortcutProblem(keys: string): ShortcutProblem | undefined {
  const parts = keys.split('+');
  // "Ctrl++" ends with the key itself.
  const key = keys.endsWith('++') ? '+' : (parts.at(-1) ?? '');
  const isFunction = /^F([1-9]|1\d|2[0-4])$/.test(key);
  const held = parts.slice(0, -1);
  if (TAKEN.includes(keys) || keys === 'Alt+F4' || held.includes('Meta')) return 'reserved';
  if (['Tab', 'Escape'].includes(key) || (key === 'Enter' && !held.includes('Ctrl')))
    return 'reserved';
  // A letter alone would fire while typing, and AltGr is Ctrl+Alt: it writes characters.
  if (held.includes('Ctrl') && held.includes('Alt')) return 'reserved';
  return isFunction || held.includes('Ctrl') || held.includes('Alt') ? undefined : 'needs-modifier';
}

/** The other action that already has these keys. */
export const conflictOf = (
  shortcuts: Shortcuts,
  action: ShortcutAction,
  keys: string,
): ShortcutAction | undefined =>
  keys === ''
    ? undefined
    : SHORTCUT_ACTIONS.find((other) => other !== action && shortcuts[other] === keys);

export const areShortcutsValid = (shortcuts: Shortcuts): boolean =>
  SHORTCUT_ACTIONS.every(
    (action) =>
      shortcuts[action] === '' ||
      (shortcutProblem(shortcuts[action]) === undefined &&
        conflictOf(shortcuts, action, shortcuts[action]) === undefined),
  );
