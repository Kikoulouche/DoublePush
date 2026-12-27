import { DEFAULT_EXCLUSIONS } from '../../core/git/defaultExclusions';
import type { ProjectChoices, Settings } from './schema';
import { DEFAULT_SHORTCUTS } from './shortcuts';

export const COLUMNS = ['private', 'public', 'changes', 'lastSend', 'branch', 'folder'] as const;
export type Column = (typeof COLUMNS)[number];

export const NOTIFIED = ['sent', 'problem', 'received'] as const;

export const DEFAULTS: Settings = {
  version: 1,
  language: 'system',
  theme: 'system',
  customThemes: [],
  mode: 'simple',
  font: 'plex',
  textSize: 'normal',
  density: 'comfortable',
  corners: 'normal',
  motion: 'system',
  sidebar: 'left',
  projectsLayout: 'list',
  columns: ['branch', 'private', 'public', 'changes', 'lastSend'],
  shortcuts: { ...DEFAULT_SHORTCUTS },
  destination: 'both',
  preview: true,
  conventional: false,
  templates: [],
  sizeWarning: 50,
  notifications: { sent: false, problem: true, received: false },
  identity: null,
  reminderHours: null,
  quietHours: null,
  valuesLocked: false,
  tray: true,
  closeToTray: false,
  launchAtLogin: false,
  ai: {
    enabled: false,
    url: 'http://127.0.0.1:11434',
    model: '',
    language: 'interface',
    style: 'simple',
    instructions: '',
    timeout: 120,
    accepted: null,
  },
  updates: { mode: 'notify', channel: 'stable', ignored: null },
  backupDays: null,
  welcomed: false,
  exclusions: [...DEFAULT_EXCLUSIONS],
  forbidden: [],
  editor: null,
  terminal: null,
  projectsFolder: null,
  groups: {},
  projects: {},
  automation: {},
  databases: {},
};

/** The settings a project really uses: its own, then those of the whole application. */
export function settingsFor(settings: Settings, id: string): ProjectChoices {
  const own = settings.projects[id] ?? {};
  const pick = <K extends keyof ProjectChoices>(key: K): ProjectChoices[K] =>
    (own[key] === undefined ? settings[key] : own[key]) as ProjectChoices[K];
  return {
    destination: pick('destination'),
    preview: pick('preview'),
    conventional: pick('conventional'),
    templates: pick('templates'),
    sizeWarning: pick('sizeWarning'),
    notifications: pick('notifications'),
    identity: pick('identity'),
    reminderHours: pick('reminderHours'),
  };
}

export function isQuiet(hours: Settings['quietHours'], now = new Date()): boolean {
  if (!hours) return false;
  const two = (value: number): string => String(value).padStart(2, '0');
  const current = `${two(now.getHours())}:${two(now.getMinutes())}`;
  const { from, to } = hours;
  return from <= to ? current >= from && current < to : current >= from || current < to;
}

/** What each section of the page holds. "Reset" and the import work by section. */
export const SECTIONS = {
  appearance: [
    'language',
    'theme',
    'customThemes',
    'mode',
    'font',
    'textSize',
    'density',
    'corners',
    'motion',
    'sidebar',
    'projectsLayout',
    'columns',
  ],
  shortcuts: ['shortcuts'],
  sending: ['destination', 'preview', 'conventional', 'templates', 'sizeWarning', 'identity'],
  files: ['exclusions', 'forbidden'],
  notifications: ['notifications', 'reminderHours', 'quietHours'],
  ai: ['ai'],
  security: ['valuesLocked'],
  application: [
    'editor',
    'terminal',
    'projectsFolder',
    'tray',
    'closeToTray',
    'launchAtLogin',
    'backupDays',
  ],
  updates: ['updates'],
} as const satisfies Record<string, readonly (keyof Settings)[]>;
export type SectionName = keyof typeof SECTIONS;
export const SECTION_NAMES = Object.keys(SECTIONS) as SectionName[];

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The sections that would not be the same afterwards. */
export const changedSections = (before: Settings, after: Settings): SectionName[] =>
  SECTION_NAMES.filter((name) => SECTIONS[name].some((key) => !same(before[key], after[key])));

export function resetSection(settings: Settings, name: SectionName): Settings {
  const keys = SECTIONS[name];
  return { ...settings, ...Object.fromEntries(keys.map((key) => [key, DEFAULTS[key]])) };
}
