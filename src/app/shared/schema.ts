import { z } from 'zod';
import { LANGUAGE_CODES } from '../../i18n/languages';
import { isForbiddenPattern } from '../../core/security/denylist';
import { databaseSchema } from '../../core/database/config';
import { COLUMNS, DEFAULTS } from './settings';
import { areShortcutsValid, SHORTCUT_ACTIONS, type ShortcutAction } from './shortcuts';
import { COLORS, type ColorName } from './theme';

/** Every rule about what is read from a file, or comes from the page. */

export const line = (maximum: number): z.ZodString =>
  z
    .string()
    .max(maximum)
    .regex(/^\P{Cc}*$/u);

export const identitySchema = z.strictObject({
  name: line(200).regex(/^[^<>]*[^<>\s][^<>]*$/),
  email: line(200).regex(/^[^<>\s]+$/),
});

export type Identity = z.infer<typeof identitySchema>;

export const exclusionsSchema = z.array(line(300).min(1)).max(500);
export const forbiddenSchema = z.array(z.string().refine(isForbiddenPattern)).max(200);

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const unique = (items: readonly string[]): boolean => new Set(items).size === items.length;

const notifications = z.strictObject({
  sent: z.boolean(),
  problem: z.boolean(),
  received: z.boolean(),
});

/** Six digits, and nothing else: a colour can neither load anything nor carry any CSS. */
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const colorShape = Object.fromEntries(COLORS.map((name) => [name, color])) as Record<
  ColorName,
  typeof color
>;
const themeName = z
  .string()
  .max(60)
  .regex(/^[^\p{Cc}\p{Cf}]*[^\p{Cc}\p{Cf}\s][^\p{Cc}\p{Cf}]*$/u);

/** Same shape as an entry of charte/themes.json. This is what a theme file holds. */
export const themeFileSchema = z.strictObject({
  nom: themeName,
  mode: z.enum(['sombre', 'clair']),
  couleurs: z.strictObject(colorShape),
});
export type ThemeFile = z.infer<typeof themeFileSchema>;

export const customThemeSchema = themeFileSchema.extend({ id: z.uuid() });
export type CustomTheme = z.infer<typeof customThemeSchema>;

const MAXIMUM_LENGTH = 20_000;

/** undefined: this is not a theme. */
export function parseTheme(text: string): ThemeFile | undefined {
  if (text.length > MAXIMUM_LENGTH) return undefined;
  try {
    return themeFileSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** What a project can decide for itself. The rest is about the whole application. */
const projectShape = {
  destination: z.enum(['both', 'private', 'public']),
  /** false: a project can be sent from the list, without seeing what leaves. */
  preview: z.boolean(),
  conventional: z.boolean(),
  /** The first one is used when a project is sent from the list. */
  templates: z.array(z.string().min(1).max(500)).max(20),
  /** In megabytes. GitHub refuses 100 and more. */
  sizeWarning: z.number().int().min(1).max(100),
  notifications,
  /** Name and e-mail of the commits. null: what Git is configured with. */
  identity: identitySchema.nullable(),
  /** Tells that work has waited for so many hours. null: never. */
  reminderHours: z.number().int().min(1).max(720).nullable(),
};
export const overridesSchema = z.strictObject(projectShape).partial();
export type ProjectChoices = z.infer<z.ZodObject<typeof projectShape>>;
export type Overrides = z.infer<typeof overridesSchema>;

/** Messages proposed by a model of Ollama. Off until the user turns it on. */
export const aiSchema = z.strictObject({
  enabled: z.boolean(),
  url: line(300).regex(/^https?:\/\/[^\s/@]+(?:\/[^\s@?#]*)?$/),
  /** Empty: none was chosen. */
  model: line(200),
  /** interface: the language of the application. */
  language: z.enum(['interface', ...LANGUAGE_CODES]),
  style: z.enum(['conventional', 'simple', 'detailed']),
  instructions: z.string().max(2000),
  /** In seconds. */
  timeout: z.number().int().min(10).max(600),
  /** The address of another machine the user agreed to send the code to. */
  accepted: line(300).nullable(),
});
export type AiSettings = z.infer<typeof aiSchema>;

/** New versions of DoublePush. */
export const updatesSchema = z.strictObject({
  /** automatic: downloaded without asking, and installed when the application closes. */
  mode: z.enum(['automatic', 'notify', 'never']),
  channel: z.enum(['stable', 'beta']),
  /** The version the user does not want to hear about. */
  ignored: line(60).nullable(),
});

/** What the page can change directly. */
const globalShape = {
  language: z.enum(['system', ...LANGUAGE_CODES]),
  theme: z.union([z.enum(['system', 'petrole', 'brume', 'contraste']), z.uuid()]),
  customThemes: z.array(customThemeSchema).max(50),
  mode: z.enum(['simple', 'advanced']),
  font: z.enum(['plex', 'system', 'mono']),
  textSize: z.enum(['normal', 'large', 'larger']),
  density: z.enum(['comfortable', 'compact']),
  corners: z.enum(['square', 'normal', 'round']),
  motion: z.enum(['system', 'none']),
  sidebar: z.enum(['left', 'right']),
  projectsLayout: z.enum(['list', 'cards']),
  /** Those that are shown, in this order. */
  columns: z.array(z.enum(COLUMNS)).refine(unique),
  shortcuts: z
    .strictObject(
      Object.fromEntries(SHORTCUT_ACTIONS.map((action) => [action, line(40)])) as Record<
        ShortcutAction,
        z.ZodString
      >,
    )
    .refine(areShortcutsValid),
  ...projectShape,
  /** No notification between these times. The first may be later than the second. */
  quietHours: z.strictObject({ from: time, to: time }).nullable(),
  /** The values of the .env files can no longer be displayed. */
  valuesLocked: z.boolean(),
  /** The icon near the clock. */
  tray: z.boolean(),
  /** Closing the window leaves the application near the clock. */
  closeToTray: z.boolean(),
  launchAtLogin: z.boolean(),
  ai: aiSchema,
  updates: updatesSchema,
  /** In days. null: backups are kept until the user deletes them. */
  backupDays: z.number().int().min(7).max(3650).nullable(),
  /** The first-run assistant went to its end. */
  welcomed: z.boolean(),
};

/** A program found by DoublePush, or a file chosen in the dialog of the system. */
const program = z.union([
  z.strictObject({ id: line(40) }),
  z.strictObject({ file: z.string().min(1).max(4000) }),
]);
export type ProgramChoice = z.infer<typeof program>;

const commandsSchema = z.array(line(1000).min(1)).max(20);
export const automationSchema = z.strictObject({ before: commandsSchema, after: commandsSchema });
export type Automation = z.infer<typeof automationSchema>;

/** Changed by methods of their own, because more than this file depends on them. */
const guardedShape = {
  /** Proposed to every new project. */
  exclusions: exclusionsSchema,
  /** Added to the forbidden list of every project. */
  forbidden: forbiddenSchema,
  editor: program.nullable(),
  terminal: program.nullable(),
  projectsFolder: z.string().max(4000).nullable(),
  /** The group each project is shown in. */
  groups: z.record(z.string(), line(60)),
  projects: z.record(z.string(), overridesSchema),
  /** Typed on this machine, and never read from a file that comes from elsewhere. */
  automation: z.record(z.string(), automationSchema),
  /** How to export the database of each project, from this machine. No password is in it. */
  databases: z.record(z.string(), databaseSchema),
};

const strict = z.strictObject({ version: z.literal(1), ...globalShape, ...guardedShape });
export type Settings = z.infer<typeof strict>;

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A file from an older version lacks the newer settings: they start with their default. */
export const settingsSchema: z.ZodType<Settings> = z.preprocess(
  (value) => (isObject(value) ? { ...DEFAULTS, ...value } : value),
  strict,
);

export const changeSchema = z.strictObject(globalShape).partial();
export type SettingsChange = z.infer<typeof changeSchema>;

// --- The file that carries them ----------------------------------------------------------------

/**
 * An exported file holds neither accounts nor tokens, nor anything about this very machine:
 * its projects, its folders, its programs, its backups, its databases, where its AI is, and the
 * commands it runs.
 */
const profileShape = {
  language: globalShape.language,
  theme: globalShape.theme,
  customThemes: globalShape.customThemes,
  mode: globalShape.mode,
  font: globalShape.font,
  textSize: globalShape.textSize,
  density: globalShape.density,
  corners: globalShape.corners,
  motion: globalShape.motion,
  sidebar: globalShape.sidebar,
  projectsLayout: globalShape.projectsLayout,
  columns: globalShape.columns,
  shortcuts: globalShape.shortcuts,
  ...projectShape,
  quietHours: globalShape.quietHours,
  valuesLocked: globalShape.valuesLocked,
  exclusions: exclusionsSchema,
  forbidden: forbiddenSchema,
};
const profileSchema = z.strictObject({
  doublepush: z.literal('settings'),
  version: z.literal(1),
  /** A file from another version may lack some of them. */
  settings: z.strictObject(profileShape).partial(),
});
export type Profile = z.infer<typeof profileSchema>['settings'];
const PROFILE_KEYS = Object.keys(profileShape) as (keyof Profile)[];
const MAXIMUM_PROFILE = 1_000_000;

export function exportProfile(settings: Settings): string {
  const kept = Object.fromEntries(PROFILE_KEYS.map((key) => [key, settings[key]]));
  return JSON.stringify({ doublepush: 'settings', version: 1, settings: kept }, null, 2) + '\n';
}

export function parseProfile(text: string): Profile | undefined {
  if (text.length > MAXIMUM_PROFILE) return undefined;
  try {
    return profileSchema.parse(JSON.parse(text)).settings;
  } catch {
    return undefined;
  }
}

/** A file may come from anyone: it can add protections, and never take one away. */
export function applyProfile(settings: Settings, profile: Profile): Settings {
  const given = Object.entries(profile).filter(([, value]) => value !== undefined);
  return {
    ...settings,
    ...(Object.fromEntries(given) as Partial<Settings>),
    forbidden: [...new Set([...settings.forbidden, ...(profile.forbidden ?? [])])],
    valuesLocked: settings.valuesLocked || profile.valuesLocked === true,
  };
}
