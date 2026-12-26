import { describe, expect, it } from 'vitest';
import {
  applyProfile,
  changeSchema,
  exportProfile,
  parseProfile,
  parseTheme,
  settingsSchema,
  type Settings,
} from '../../src/app/shared/schema';
import {
  changedSections,
  DEFAULTS,
  isQuiet,
  resetSection,
  SECTIONS,
  settingsFor,
} from '../../src/app/shared/settings';
import {
  areShortcutsValid,
  combination,
  conflictOf,
  DEFAULT_SHORTCUTS,
  shortcutProblem,
  type KeyPress,
} from '../../src/app/shared/shortcuts';
import { builtIn, contrastProblems, lookAlike, themeOf } from '../../src/app/shared/theme';
import { conventional, fillTemplate, isConventional, isScope } from '../../src/app/shared/message';
import { parseCommand } from '../../src/core/projects/commands';
import { parseProjectFile } from '../../src/core/projects/projectFile';
import { DenyList, FORBIDDEN_PATTERNS, isForbiddenPattern } from '../../src/core/security/denylist';

const theme = builtIn('petrole');
const id = '3f0c7f0e-8d0b-4a53-9d8f-0d6a5b1f6f10';

describe('a theme file', () => {
  it('is read when it only holds colours', () => {
    expect(parseTheme(JSON.stringify(theme))).toEqual(theme);
  });

  it.each([
    ['CSS', { ...theme, couleurs: { ...theme.couleurs, fond: 'url(https://a.example/x)' } }],
    ['a longer value', { ...theme, couleurs: { ...theme.couleurs, fond: '#000000;color:red' } }],
    ['a line after the colour', { ...theme, couleurs: { ...theme.couleurs, fond: '#000000\n' } }],
    ['a colour name', { ...theme, couleurs: { ...theme.couleurs, fond: 'red' } }],
    ['an unknown colour', { ...theme, couleurs: { ...theme.couleurs, script: '#000000' } }],
    ['another field', { ...theme, css: 'body{}' }],
    ['a missing colour', { ...theme, couleurs: { fond: '#000000' } }],
    ['no name', { ...theme, nom: ' ' }],
    ['a name that turns the text around', { ...theme, nom: 'a\u202eb' }],
    ['another mode', { ...theme, mode: 'x"] body' }],
    ['a list', [theme]],
  ])('is refused with %s', (_, value) => {
    expect(parseTheme(JSON.stringify(value))).toBeUndefined();
  });

  it('is refused when it is not JSON, or too long', () => {
    expect(parseTheme('{')).toBeUndefined();
    expect(parseTheme(`{"__proto__":${JSON.stringify(theme)}}`)).toBeUndefined();
    expect(parseTheme(JSON.stringify(theme) + ' '.repeat(30_000))).toBeUndefined();
  });
});

describe('the colours', () => {
  it.each(['petrole', 'brume', 'contraste'] as const)('are readable in %s', (name) => {
    const { couleurs } = builtIn(name);
    expect(contrastProblems(couleurs)).toEqual([]);
    expect(lookAlike(couleurs.public, couleurs.prive)).toBe(false);
  });

  it('are reported when they are hard to read', () => {
    const problems = contrastProblems({ ...theme.couleurs, texte: '#304050' });
    expect(problems.map(({ text, ground }) => `${text} ${ground}`)).toEqual([
      'texte fond',
      'texte surface',
      'texte surface-2',
      'texte danger-fond',
    ]);
  });

  it('of the two sides must not be taken for each other', () => {
    expect(lookAlike('#3CC4B0', '#40D0A0')).toBe(true);
    expect(lookAlike('#FF2020', '#FF2050')).toBe(true);
    expect(lookAlike('#808080', '#909090')).toBe(true);
    expect(lookAlike('#3CC4B0', '#F2A93B')).toBe(false);
  });

  it('come back to the system when a theme is gone', () => {
    expect(themeOf(id, 'brume', [])).toEqual(builtIn('brume'));
    expect(themeOf(id, 'brume', [{ ...theme, id }]).couleurs).toEqual(theme.couleurs);
    expect(themeOf('system', 'contraste', [])).toEqual(builtIn('contraste'));
  });
});

describe('shortcuts', () => {
  const press = (key: string, code: string, held: Partial<KeyPress> = {}): string | undefined =>
    combination({
      key,
      code,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      ...held,
    });

  it('are named by what is written on the keys', () => {
    expect(press('s', 'KeyS', { ctrlKey: true })).toBe('Ctrl+S');
    expect(press('S', 'KeyS', { ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+S');
    // French keyboard: the "1" key gives "&", and "A" is where others have "Q".
    expect(press('&', 'Digit1', { ctrlKey: true })).toBe('Ctrl+1');
    expect(press('a', 'KeyQ', { ctrlKey: true })).toBe('Ctrl+A');
    expect(press('F5', 'F5')).toBe('F5');
    expect(press('Control', 'ControlLeft', { ctrlKey: true })).toBeUndefined();
  });

  it('all work at first', () => {
    expect(areShortcutsValid({ ...DEFAULT_SHORTCUTS })).toBe(true);
  });

  it('cannot take what is needed to type, copy or leave', () => {
    for (const keys of ['Ctrl+C', 'Ctrl+V', 'Ctrl+Z', 'Alt+F4', 'Meta+L', 'Ctrl+Alt+E', 'Enter'])
      expect(shortcutProblem(keys), keys).toBe('reserved');
    for (const keys of ['A', 'Shift+A', '1', 'Space'])
      expect(shortcutProblem(keys), keys).toBe('needs-modifier');
    for (const keys of ['Ctrl+B', 'Alt+B', 'F9', 'Ctrl++', 'Ctrl+Enter'])
      expect(shortcutProblem(keys), keys).toBeUndefined();
  });

  it('are never shared by two actions', () => {
    const shortcuts = { ...DEFAULT_SHORTCUTS };
    expect(conflictOf(shortcuts, 'journal', 'F5')).toBe('refresh');
    expect(conflictOf(shortcuts, 'refresh', 'F5')).toBeUndefined();
    expect(conflictOf({ ...shortcuts, send: '' }, 'journal', '')).toBeUndefined();
    const shared = { ...shortcuts, journal: 'F5' };
    expect(changeSchema.safeParse({ shortcuts: shared }).success).toBe(false);
    expect(changeSchema.safeParse({ shortcuts }).success).toBe(true);
  });
});

describe('settings', () => {
  it('of an older version start with the defaults for what is new', () => {
    const old = {
      version: 1,
      language: 'fr',
      theme: 'brume',
      mode: 'advanced',
      textSize: 'large',
      identity: null,
      welcomed: true,
      groups: { a: 'Clients' },
    };
    expect(settingsSchema.parse(old)).toEqual({ ...DEFAULTS, ...old });
  });

  it('that are damaged are refused', () => {
    for (const bad of [
      { theme: 'x' },
      { columns: ['private', 'private'] },
      { sizeWarning: 101 },
      { forbidden: ['a/b'] },
      { unknown: 1 },
      { quietHours: { from: '25:00', to: '08:00' } },
    ])
      expect(settingsSchema.safeParse({ ...DEFAULTS, ...bad }).success).toBe(false);
    for (const bad of [null, [], 'x']) expect(settingsSchema.safeParse(bad).success).toBe(false);
  });

  it('that matter for safety are not changed as simple choices', () => {
    for (const key of [
      'forbidden',
      'exclusions',
      'editor',
      'terminal',
      'projectsFolder',
      'automation',
      'projects',
      'version',
    ] as const)
      expect(changeSchema.safeParse({ [key]: DEFAULTS[key] }).success, key).toBe(false);
  });

  it('only change what is asked', () => {
    expect(changeSchema.parse({ theme: 'brume' })).toEqual({ theme: 'brume' });
  });

  it('can be replaced for a project, even by "nothing"', () => {
    const identity = { name: 'A', email: 'a@example.invalid' };
    const settings: Settings = {
      ...DEFAULTS,
      identity,
      projects: { one: { identity: null, preview: false } },
    };
    expect(settingsFor(settings, 'one')).toMatchObject({ identity: null, preview: false });
    expect(settingsFor(settings, 'two')).toMatchObject({ identity, preview: true });
  });

  it('each belong to one category at most', () => {
    const keys = Object.values(SECTIONS).flat();
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('go back to their first value by category', () => {
    const settings: Settings = {
      ...DEFAULTS,
      theme: 'brume',
      sizeWarning: 10,
      groups: { a: 'b' },
      welcomed: true,
    };
    expect(resetSection(settings, 'sending')).toEqual({ ...settings, sizeWarning: 50 });
    expect(changedSections(settings, DEFAULTS)).toEqual(['appearance', 'sending']);
  });

  it('keep quiet hours, even over midnight', () => {
    const at = (hour: number, minute = 0): Date => new Date(2030, 0, 1, hour, minute);
    const night = { from: '22:00', to: '08:00' };
    expect([21, 22, 23, 0, 7, 8, 12].map((hour) => isQuiet(night, at(hour)))).toEqual([
      false,
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(isQuiet({ from: '12:00', to: '14:00' }, at(13))).toBe(true);
    expect(isQuiet({ from: '12:00', to: '14:00' }, at(14))).toBe(false);
    expect(isQuiet(null, at(3))).toBe(false);
  });
});

describe('a settings file', () => {
  const mine: Settings = {
    ...DEFAULTS,
    theme: 'brume',
    forbidden: ['*.secret'],
    valuesLocked: true,
    groups: { [id]: 'Clients' },
    projects: { [id]: { preview: false } },
    projectsFolder: '/somewhere/private',
    editor: { file: '/opt/editor' },
    terminal: { id: 'xterm' },
    automation: { [id]: { before: ['npm test'], after: [] } },
    backupDays: 30,
  };

  it('comes back as it was, without anything about this computer', () => {
    const text = exportProfile(mine);
    for (const word of [id, 'Clients', '/somewhere', '/opt', 'xterm', 'npm test', 'backupDays'])
      expect(text).not.toContain(word);
    const profile = parseProfile(text);
    expect(profile).toBeDefined();
    if (profile) expect(applyProfile(mine, profile)).toEqual(mine);
  });

  it('adds protections and never removes one', () => {
    const profile = parseProfile(exportProfile({ ...DEFAULTS, forbidden: ['*.other'] }));
    if (!profile) throw new Error('not read');
    const next = applyProfile(mine, profile);
    expect(next.forbidden).toEqual(['*.secret', '*.other']);
    expect(next.valuesLocked).toBe(true);
    expect(next).toMatchObject({ automation: mine.automation, editor: mine.editor });
  });

  it('is refused when it holds more than settings', () => {
    const file = JSON.parse(exportProfile(DEFAULTS)) as { settings: object };
    const add = (more: object): string =>
      JSON.stringify({ ...file, settings: { ...file.settings, ...more } });
    expect(parseProfile(add({}))).toBeDefined();
    for (const more of [
      { automation: { [id]: { before: ['rm -r x'], after: [] } } },
      { editor: { file: '/tmp/x' } },
      { accounts: [] },
      { projects: {} },
      { forbidden: ['*'] },
      { customThemes: [{ ...theme, id, css: 'x' }] },
    ])
      expect(parseProfile(add(more)), JSON.stringify(more)).toBeUndefined();
    expect(parseProfile('{}')).toBeUndefined();
    expect(parseProfile('not json')).toBeUndefined();
  });
});

describe('additions to the forbidden list', () => {
  it('never shorten it', () => {
    const list = new DenyList(['*.secret', 'notes/', '.ENV.EXAMPLE']);
    expect(list.patterns).toEqual([...FORBIDDEN_PATTERNS, '*.secret', 'notes/', '.ENV.EXAMPLE']);
    expect(list.match('a/b.SECRET')).toBe('*.secret');
    expect(list.match('notes/today.md')).toBe('notes/');
    expect(list.match('notes')).toBeUndefined();
    expect(list.match('.env')).toBe('.env');
    // The user has the last word on what the original list lets through.
    expect(list.match('.env.example')).toBe('.ENV.EXAMPLE');
    expect(new DenyList().match('.env.example')).toBeUndefined();
  });

  it('do not turn the original names into additions', () => {
    // This is how the pre-push check gets the whole list.
    const list = new DenyList(new DenyList(['*.secret']).patterns);
    expect(list.additions).toEqual(['*.secret']);
    expect(list.match('.env.example')).toBeUndefined();
    expect(list.with(['b']).with([]).additions).toEqual(['*.secret', 'b']);
  });

  it('are names, and cannot take forever', () => {
    for (const good of ['*.secret', 'notes/', 'Été', 'a*b*c*', 'data?.csv', '#x', 'a b'])
      expect(isForbiddenPattern(good), good).toBe(true);
    for (const bad of ['', '*', '**', '/', 'a/b', '/a', 'a\\b', ' a', 'a\n', '*a*b*c*', '.', '!'])
      expect(isForbiddenPattern(bad), bad).toBe(false);
    const list = new DenyList(['*a*a*a']);
    const start = Date.now();
    list.match(`${'a'.repeat(254)}b`);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('that come with a project are checked', () => {
    const file = { version: 1, name: 'Shop', publicUrl: null, branch: 'main', exclusions: [] };
    expect(parseProjectFile(JSON.stringify(file))?.forbidden).toEqual([]);
    const forbidden = ['*.secret'];
    expect(parseProjectFile(JSON.stringify({ ...file, forbidden }))?.forbidden).toEqual(forbidden);
    for (const more of [{ forbidden: ['*'] }, { allowed: ['.env'] }, { commands: ['x'] }])
      expect(parseProjectFile(JSON.stringify({ ...file, ...more }))).toBeUndefined();
  });
});

describe('messages', () => {
  it('follow Conventional Commits when asked', () => {
    const parts = { type: 'feat', scope: 'cart', breaking: true, text: 'add a discount' } as const;
    expect(conventional(parts)).toBe('feat(cart)!: add a discount');
    expect(conventional({ ...parts, scope: '', breaking: false })).toBe('feat: add a discount');
    expect(isConventional(conventional(parts))).toBe(true);
    for (const text of ['Fix: x', 'feat:x', 'feature: x', 'fix the cart'])
      expect(isConventional(text), text).toBe(false);
    expect(isScope('cart/été-2')).toBe(true);
    expect(isScope('a) b')).toBe(false);
  });

  it('fill in a template once, and leave the rest', () => {
    const values = { project: '{date}', branch: 'main', files: 3 };
    const now = new Date(2030, 4, 6, 7, 8);
    expect(fillTemplate('{project} {date} {time} {branch} {files} {x}', values, now)).toBe(
      '{date} 2030-05-06 07:08 main 3 {x}',
    );
  });
});

describe('a command', () => {
  it('is a program and its arguments', () => {
    expect(parseCommand('npm run build')).toEqual(['npm', 'run', 'build']);
    expect(parseCommand(` "my tool"  --name='a b' "" $HOME`)).toEqual([
      'my tool',
      '--name=a b',
      '',
      '$HOME',
    ]);
    expect(parseCommand('C:\\tools\\x.exe a')).toEqual(['C:\\tools\\x.exe', 'a']);
    expect(parseCommand('echo "a && b"')).toEqual(['echo', 'a && b']);
  });

  it('is refused when it needs a shell', () => {
    for (const line of ['a && b', 'a | b', 'a; b', 'a > b', 'a `b`', '"a', '', '""'])
      expect(() => parseCommand(line), line).toThrow();
  });
});
