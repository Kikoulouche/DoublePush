import type { Language } from '../../i18n/languages';
import { z } from 'zod';
import type { ErrorCode } from '../../core/errors';
import type { Skipped } from '../../core/git/completeRepo';
import type { Obstacle, RemoteInfo, Situation, Warning } from '../../core/projects/analyze';
import type { HistoryEntry } from '../../core/projects/history';
import type { PrivateFile } from '../../core/projects/privateFiles';
import type { Plan } from '../../core/projects/setup';
import type { Finding } from '../../core/security/findings';
import type { Remedy } from '../../core/security/remedy';
import { INSTALLER_IDS, type Installer } from '../../core/projects/dependencies';
import type { Trap } from '../../core/projects/portability';
import type { Conflict, ReceiveNotice, ReceiveStep, SideNews } from '../../core/sync/receive';
import type { PreviewFile, SendStep, SideStatus } from '../../core/sync/send';
import type { Explanation } from '../../core/projects/explain';
import type { Backup } from '../../core/storage/backups';
import { databaseSchema, type DatabaseConfig } from '../../core/database/config';
import type { EnvDatabase } from '../../core/database/env';
import type { ExportFile } from '../../core/database/export';
import type { EnvExample } from '../../core/projects/envExample';
import type { CommitFile, FileVersion } from '../../core/projects/versions';
import type { Versions as VersionList } from '../../core/release/versions';
import type { InstallKind } from '../../platform/installation';
import type { Release } from '../../services/provider';
import {
  automationSchema,
  changeSchema,
  customThemeSchema,
  exclusionsSchema,
  forbiddenSchema,
  identitySchema,
  line,
  overridesSchema,
  type Automation,
  type Identity,
  type Settings,
  type ThemeFile,
} from './schema';
import { SECTION_NAMES, type SectionName } from './settings';

/** Everything the interface may ask of the main process. Nothing else crosses the border. */

const id = z.uuid();
const toolKind = z.enum(['editor', 'terminal']);
const byId = z.strictObject({ id });
const nothing = z.undefined();

export type { Release, Settings };

const publicChoice = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  /** The remote found in .git. */
  z.strictObject({ kind: z.literal('remote') }),
  z.strictObject({ kind: z.literal('address'), url: line(500), account: id.nullable() }),
]);
export type PublicChoice = z.infer<typeof publicChoice>;

const setupChoices = z.strictObject({
  name: line(100),
  private: z.strictObject({
    url: line(500),
    account: id.nullable(),
    /** Without an account: the user states that this repository is private. */
    confirmed: z.boolean(),
  }),
  public: publicChoice,
  allowInsecure: z.boolean(),
  confirmDiverged: z.boolean(),
  gitignore: z.string().max(100_000).nullable(),
  exclusions: exclusionsSchema,
});
export type Choices = z.infer<typeof setupChoices>;

const token = z.string().min(1).max(4000);
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);

const pick = z.enum(['mine', 'theirs']);
const decision = z.discriminatedUnion('choice', [
  z.strictObject({ choice: pick }),
  /** What the user saved in the editor. */
  z.strictObject({ choice: z.literal('edited') }),
  z.strictObject({ choice: z.literal('keys'), keys: z.record(z.string().max(500), pick) }),
]);
export type Decision = z.infer<typeof decision>;
const conflict = z.strictObject({ id, conflict: fingerprint });
const filePath = z.string().min(1).max(4000);
const commit = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);
const versionName = line(60).min(5);
const notes = z.string().max(100_000);

export const inputs = {
  'app.start': nothing,
  'app.settings': changeSchema,
  /** Exclusions of new projects, and names no project may publish. */
  'app.files': z.strictObject({
    exclusions: exclusionsSchema,
    forbidden: forbiddenSchema,
    /** Makes the same changes to the exclusions of the projects that are already there. */
    everywhere: z.boolean(),
  }),
  'app.reset': z.strictObject({ section: z.enum(SECTION_NAMES) }),
  /** Editors and terminals found on this computer. */
  'app.tools': nothing,
  /** custom: opens the file selector of the system. The page never names a program itself. */
  'app.tool': z.strictObject({
    kind: toolKind,
    choice: z.discriminatedUnion('to', [
      z.strictObject({ to: z.enum(['none', 'custom']) }),
      z.strictObject({ to: z.literal('known'), id: line(40) }),
    ]),
  }),
  'app.projectsFolder': z.strictObject({ action: z.enum(['choose', 'forget']) }),
  'app.notify': nothing,

  'updates.state': nothing,
  'updates.check': nothing,
  'updates.download': nothing,
  /** Stops the download, or drops what was downloaded. */
  'updates.cancel': nothing,
  'updates.ignore': z.strictObject({ ignored: z.boolean() }),
  /** Closes the application, installs the version that waits, and starts again. */
  'updates.restart': nothing,
  /** Opens the page of the version that was found. */
  'updates.page': nothing,

  'theme.import': nothing,
  'theme.export': customThemeSchema.omit({ id: true }),
  'profile.export': nothing,
  /** Reads a file, and tells what it would change. */
  'profile.choose': nothing,
  'profile.apply': nothing,

  'backups.list': nothing,
  'backups.remove': z.strictObject({ id, name: line(100) }),
  'backups.open': nothing,

  /** Opens every project, which puts back any protection that is gone. */
  'security.check': nothing,
  'security.accepted': nothing,
  'app.link': z.discriminatedUnion('to', [
    z.strictObject({ to: z.enum(['git', 'github-token']) }),
    z.strictObject({ to: z.literal('forgejo-token'), url: line(500) }),
  ]),

  'accounts.list': nothing,
  'accounts.add': z.strictObject({
    kind: z.enum(['forgejo', 'github']),
    url: line(500),
    token,
    allowInsecure: z.boolean(),
    authority: z.string().max(65_536).nullable(),
  }),
  'accounts.renew': z.strictObject({ id, token }),
  'accounts.test': byId,
  'accounts.remove': byId,
  /** Name and e-mail of the commits sent with this account. */
  'accounts.identity': z.strictObject({ id, identity: identitySchema.nullable() }),
  'accounts.repositories': byId,
  'accounts.createRepository': z.strictObject({ id, name: line(100), private: z.boolean() }),
  'accounts.chooseAuthority': nothing,

  /** Opens the folder selector of the system. */
  'setup.choose': nothing,
  'setup.analyze': z.strictObject({ publicRemote: line(200).nullable() }),
  'setup.accept': z.strictObject({ fingerprint }),
  'setup.plan': setupChoices,
  'setup.add': setupChoices,
  'setup.cancel': nothing,

  /** Brings a private repository here, and tells what it holds. */
  'recover.download': z.strictObject({
    url: line(500),
    account: id.nullable(),
    allowInsecure: z.boolean(),
  }),
  /** Opens the folder selector of the system: where the project will be created. */
  'recover.choose': nothing,
  'recover.place': z.strictObject({
    name: line(100),
    folder: line(200),
    /** remote: the address written in the project itself, once the user has read it. */
    public: publicChoice,
    confirmed: z.boolean(),
    confirmDiverged: z.boolean(),
  }),
  'recover.cancel': nothing,

  'projects.list': nothing,
  'project.summary': byId,
  /** Asks the servers whether they are ahead. */
  'project.check': byId,
  'project.open': byId,
  'project.send': z.strictObject({
    id,
    message: z.string().max(20_000),
    /** Absent: what the settings say. */
    sides: z.enum(['both', 'private', 'public']).optional(),
    /** After an export that failed: sends all the same, with the previous one if there is one. */
    withoutDatabase: z.boolean().optional(),
  }),
  'project.retry': byId,
  /** Joins what the other machines sent. Conflicts are decided by calling it again. */
  'project.receive': z.strictObject({ id, decisions: z.record(fingerprint, decision) }),
  'project.leaveConflicts': byId,
  /** Contents, only when the user asks to see them. */
  'project.conflictTexts': conflict,
  'project.conflictKey': conflict.extend({ key: z.string().max(500) }),
  'project.conflictEditor': conflict,
  'project.lineEndings': byId,
  'project.installers': byId,
  'project.install': z.strictObject({ id, installer: z.enum(INSTALLER_IDS) }),
  'project.cancel': byId,
  'project.remedy': z.strictObject({
    id,
    fingerprint,
    remedy: z.enum(['ignore', 'untrack', 'accept']),
  }),
  'project.revoke': z.strictObject({ id, fingerprint }),
  'project.privateFiles': byId,
  'project.history': byId,
  'project.update': z.strictObject({
    id,
    name: line(100),
    group: line(60),
    exclusions: exclusionsSchema,
    forbidden: forbiddenSchema,
  }),
  /** Replaces what the project decides for itself. What is absent follows the application. */
  'project.choices': z.strictObject({ id, choices: overridesSchema }),
  'project.automation': z.strictObject({ id, automation: automationSchema }),
  /** Where a file would go, and why. */
  'project.explain': z.strictObject({ id, path: line(1000) }),
  'project.tool': z.strictObject({ id, kind: toolKind }),
  'project.keysChanged': byId,
  'project.analyze': byId,
  'project.connect': z.strictObject({
    id,
    public: publicChoice,
    confirmDiverged: z.boolean(),
  }),
  'project.remove': z.strictObject({ id, restoreGit: z.boolean() }),
  'project.folder': byId,

  /** What each .env.example could hold: names only. */
  'project.envExamples': byId,
  /** `content`: exactly what was shown. */
  'project.writeEnvExample': z.strictObject({ id, path: filePath, content: z.string() }),
  'project.commitFiles': z.strictObject({ id, commit }),
  'project.fileVersions': z.strictObject({ id, path: filePath }),
  'project.restoreFile': z.strictObject({ id, path: filePath, commit }),

  /** The models that are installed, at the address of the settings. */
  'ai.models': nothing,
  /** Proposes a message, from what the public side would receive. */
  'ai.message': byId,
  'ai.notes': z.strictObject({ id, notes }),

  /** The containers at work on this machine. */
  'database.containers': nothing,
  /** Reads the .env files of the project: only asked once the user agreed. */
  'project.databaseFromEnv': byId,
  /** password: null leaves the one that is known. */
  'project.database': z.strictObject({
    id,
    config: databaseSchema.nullable(),
    password: z.string().max(1000).nullable(),
  }),
  'project.databaseView': byId,
  'project.databaseTables': byId,
  'project.databaseExport': byId,
  'project.databaseRestore': z.strictObject({ id, file: filePath, confirmed: line(64) }),

  'project.versions': byId,
  /** Names the last public commit, on both servers. */
  'project.createVersion': z.strictObject({ id, name: versionName }),
  /** Opens the file selector of the system, and checks what was chosen. */
  'project.chooseAssets': byId,
  'project.dropAsset': z.strictObject({ id, asset: z.uuid() }),
  /** Nobody else sees a draft. `vouched`: files that could not be read, checked by the user. */
  'project.draftRelease': z.strictObject({
    id,
    tag: versionName,
    title: line(200).min(1),
    notes,
    vouched: z.array(z.uuid()).max(50),
  }),
  'project.publishRelease': z.strictObject({
    id,
    release: z.int(),
    title: line(200).min(1),
    notes,
  }),
  /** Opens the page of a version. */
  'project.releasePage': z.strictObject({ id, release: z.int() }),

  'journal.list': nothing,
  'journal.report': nothing,
  'journal.clear': nothing,
} as const;

export type Method = keyof typeof inputs;
export type Input<M extends Method> = z.infer<(typeof inputs)[M]>;

export interface Failure {
  code: ErrorCode | 'unknown';
  /** For developers, and cleaned of any secret. */
  message: string;
}

export interface StartInfo {
  version: string;
  platform: 'windows' | 'linux' | 'other';
  settings: Settings;
  /** The language of the system, when it is one of ours. */
  systemLanguage: Language;
  git: { version: string } | { failure: Failure };
  gitIdentity: { name: string; email: string } | null;
  /** session: this system has no keyring, so tokens are forgotten when the application closes. */
  tokens: 'protected' | 'session';
  /** Folders put back as they were after an interrupted setup. */
  restored: string[];
}

export interface UpdateView {
  kind: InstallKind;
  checking: boolean;
  /** When the last answer came. null: not since the application started. */
  checkedAt: number | null;
  failure: Failure | null;
  found: {
    version: string;
    notes: string;
    size: number | null;
    /** The user has to install it: another program manages these files, or they cannot be changed. */
    byHand: boolean;
    ignored: boolean;
    state: 'found' | 'downloading' | 'ready';
    /** From 0 to 1. */
    progress: number;
  } | null;
}

export interface AccountView {
  id: string;
  kind: 'forgejo' | 'github';
  url: string;
  login: string;
  allowInsecure: boolean;
  /** false: it must be entered again. */
  hasToken: boolean;
  identity: Identity | null;
  /** Names of the projects that use it. */
  projects: string[];
}

export interface RepositoryView {
  name: string;
  owner: string;
  url: string;
  visibility: 'private' | 'public' | 'unknown';
  empty: boolean;
}

export interface FindingView {
  finding: Finding;
  remedies: Remedy[];
}

export interface AnalysisView {
  root: string;
  name: string;
  situation: Situation;
  hasGitFolder: boolean;
  branch: string;
  remotes: RemoteInfo[];
  publicRemote: RemoteInfo | null;
  obstacles: Obstacle[];
  warnings: Warning[];
  privateFindings: Finding[];
  exposedFindings: Finding[];
  unpublishedCommits: number;
  gitignore: { kinds: string[]; text: string } | null;
  defaultExclusions: string[];
}

export type SideState =
  | 'up-to-date'
  | 'to-send'
  | 'blocked'
  | 'failed'
  /** The server has commits this machine lacks. */
  | 'behind'
  /** The server could not be asked. */
  | 'offline';

export interface SideView {
  state: SideState;
  failure: Failure | null;
}

export interface ProjectSummary {
  id: string;
  name: string;
  root: string;
  group: string;
  branch: string;
  /** Set when the project cannot be opened: the rest is then only what was remembered. */
  failure: Failure | null;
  /** Files changed since the last commit. */
  changes: number;
  private: SideView;
  /** null: private only. */
  public: SideView | null;
  lastSend: string | null;
  /** The online history holds secrets the user has not dealt with. */
  exposed: boolean;
  busy: boolean;
}

export interface ProjectDetails extends ProjectSummary {
  preview: { private: PreviewFile[]; public: PreviewFile[] | null };
  findings: FindingView[];
  checkFailure: Failure | null;
  skipped: Skipped[];
  traps: Trap[];
  /** Files both sides changed, that wait for a decision. */
  conflicts: Conflict[];
  /** A side whose last send failed can be tried again. */
  canRetry: boolean;
  hookRepaired: boolean;
  privateUrl: string;
  publicUrl: string | null;
  exclusions: string[];
  /** Names this project adds to the forbidden list. */
  forbidden: string[];
  automation: Automation;
  /** The name of the database exported before each send. */
  database: string | null;
  /** .git can become again what it was before the project was added. */
  replacedGit: boolean;
  /** What must be dealt with before the public side opens. */
  exposedFindings: Finding[];
  accepted: { fingerprint: string; rule: string; at: string }[];
}

export interface ReceiveOutcome {
  /** To be decided. While there is one, nothing moved in the folder. */
  conflicts: Conflict[];
  /** null while there are conflicts. */
  received: {
    private: Omit<SideNews, 'error'> & { failure: Failure | null };
    public: Omit<SideNews, 'error'> & { failure: Failure | null };
    changed: number;
    notices: ReceiveNotice[];
    /** Files that were in the way, and the folder that keeps them. */
    aside: string[];
    asideFolder: string | null;
    impossible: string[];
    exposed: boolean;
  } | null;
  commands: string[];
}

/** null: this side does not have it, or it is not a text. */
export interface Versions {
  mine: string | null;
  theirs: string | null;
}

export interface RecoveryView {
  /** Suggested by the project itself, or taken from its address. */
  name: string;
  branch: string;
  files: number;
  publicUrl: string | null;
  invalidProjectFile: boolean;
  impossible: string[];
}

export interface SideOutcome {
  status: SideStatus;
  failure: Failure | null;
}

export interface SendOutcome {
  private: SideOutcome;
  public: SideOutcome;
  findings: FindingView[];
  skipped: Skipped[];
  excluded: string[];
  commands: string[];
  /** A command of the user that failed around the send. */
  commandFailure: { when: 'before' | 'after'; failure: Failure } | null;
  /** The export of the database failed: nothing was sent, and the user decides. */
  databaseFailure: Failure | null;
}

export interface DatabaseView {
  config: DatabaseConfig | null;
  /** The keyring has it. */
  hasPassword: boolean;
  exports: ExportFile[];
}

/** A file to be attached to a version. */
export interface AssetView {
  id: string;
  name: string;
  size: number;
  findings: Finding[];
  /** Part of it could not be read: the user must vouch for it. */
  opaque: boolean;
}

export interface VersionsView extends Omit<VersionList, 'changes'> {
  /** The changes since the last version, ready to be edited. */
  notes: string;
  /** The service that can hold a page for each version. null: only the tag is made. */
  service: 'forgejo' | 'github' | null;
  releases: Release[];
  /** The service could not be asked. */
  failure: Failure | null;
  assets: AssetView[];
}

export interface TagOutcome {
  private: SideOutcome;
  public: SideOutcome;
  findings: FindingView[];
}

export type ReleaseOutcome = { release: Release } | { findings: FindingView[] };

export interface ToolsView {
  editor: { id: string; name: string }[];
  terminal: { id: string; name: string }[];
}

export interface ProtectionView {
  id: string;
  name: string;
  /** repaired: something had removed a protection, and it is back. */
  state: 'intact' | 'repaired' | 'unavailable';
  failure: Failure | null;
}

export interface AcceptedView {
  project: { id: string; name: string };
  fingerprint: string;
  rule: string;
  at: string;
}

export interface JournalEntry {
  id: string;
  at: string;
  action:
    | 'send'
    | 'retry'
    | 'receive'
    | 'recover-project'
    | 'install'
    | 'add-project'
    | 'connect-public'
    | 'update-project'
    | 'remove-project'
    | 'remedy'
    | 'keys-changed'
    | 'add-account'
    | 'renew-account'
    | 'remove-account'
    | 'files-update'
    | 'remove-backup'
    | 'write-example'
    | 'restore-file'
    | 'export-database'
    | 'restore-database'
    | 'create-version'
    | 'draft-release'
    | 'publish-release'
    | 'create-repository';
  project: string | null;
  /** waiting: conflicts must be decided. */
  outcome: 'ok' | 'partial' | 'failed' | 'cancelled' | 'waiting';
  private: SideStatus | null;
  public: SideStatus | null;
  failure: Failure | null;
  commands: string[];
}

export interface Outputs {
  'app.start': StartInfo;
  'app.settings': Settings;
  'app.link': null;
  'app.files': Settings;
  'app.reset': Settings;
  'app.tools': ToolsView;
  'app.tool': Settings;
  'app.projectsFolder': Settings;
  /** false: this system does not show any. */
  'app.notify': boolean;
  'updates.state': UpdateView;
  'updates.check': UpdateView;
  'updates.download': UpdateView;
  'updates.cancel': UpdateView;
  'updates.ignore': Settings;
  'updates.restart': null;
  'updates.page': null;
  'theme.import': ThemeFile | null;
  'theme.export': boolean;
  'profile.export': boolean;
  'profile.choose': { sections: SectionName[] } | null;
  'profile.apply': Settings;
  'backups.list': Backup[];
  'backups.remove': Backup[];
  'backups.open': null;
  'security.check': ProtectionView[];
  'security.accepted': AcceptedView[];
  'accounts.list': AccountView[];
  'accounts.add': { account: AccountView; missing: string[] };
  'accounts.renew': { missing: string[] };
  'accounts.test': { login: string; missing: string[] };
  'accounts.remove': null;
  'accounts.identity': null;
  'accounts.repositories': RepositoryView[];
  'accounts.createRepository': RepositoryView;
  'accounts.chooseAuthority': string | null;
  'setup.choose': AnalysisView | null;
  'setup.analyze': AnalysisView;
  'setup.accept': AnalysisView;
  'setup.plan': Plan;
  'setup.add': { id: string };
  'setup.cancel': null;
  'recover.download': RecoveryView;
  'recover.choose': string | null;
  'recover.place': { id: string };
  'recover.cancel': null;
  'projects.list': ProjectSummary[];
  'project.summary': ProjectSummary;
  'project.check': ProjectSummary;
  'project.open': ProjectDetails;
  'project.send': SendOutcome;
  'project.retry': SendOutcome;
  'project.receive': ReceiveOutcome;
  'project.leaveConflicts': null;
  'project.conflictTexts': Versions;
  'project.conflictKey': Versions;
  'project.conflictEditor': null;
  'project.lineEndings': ProjectDetails;
  'project.installers': Installer[];
  'project.install': null;
  'project.cancel': null;
  'project.remedy': ProjectDetails;
  'project.revoke': ProjectDetails;
  'project.privateFiles': PrivateFile[];
  'project.history': HistoryEntry[];
  'project.update': ProjectDetails;
  'project.choices': Settings;
  'project.automation': ProjectDetails;
  'project.explain': Explanation;
  'project.tool': null;
  'project.keysChanged': ProjectDetails;
  'project.analyze': AnalysisView;
  'project.connect': ProjectDetails;
  'project.remove': { kept: string[] };
  'project.folder': null;
  'project.envExamples': EnvExample[];
  'project.writeEnvExample': EnvExample[];
  'project.commitFiles': CommitFile[];
  'project.fileVersions': FileVersion[];
  /** Where the file that was replaced is kept. */
  'project.restoreFile': { backup: string | null };
  'ai.models': string[];
  'ai.message': string;
  'ai.notes': string;
  'database.containers': { runtime: 'docker' | 'podman'; name: string; image: string }[];
  'project.databaseFromEnv': EnvDatabase[];
  'project.database': DatabaseView;
  'project.databaseView': DatabaseView;
  'project.databaseTables': string[];
  'project.databaseExport': DatabaseView;
  'project.databaseRestore': { backup: string };
  'project.versions': VersionsView;
  'project.createVersion': TagOutcome;
  'project.chooseAssets': AssetView[];
  'project.dropAsset': AssetView[];
  'project.draftRelease': ReleaseOutcome;
  'project.publishRelease': ReleaseOutcome;
  'project.releasePage': null;
  'journal.list': JournalEntry[];
  'journal.report': string;
  'journal.clear': null;
}

export type Answer<M extends Method> = { ok: Outputs[M] } | { failure: Failure };

export type CommandStep = 'running-before' | 'running-after' | 'exporting';

/** Progress of a send, or of a reception. */
export interface StepEvent {
  id: string;
  step: SendStep | ReceiveStep | CommandStep;
}

/** What the preload script gives to the page. */
export interface Bridge {
  call(method: string, input: unknown): Promise<unknown>;
  onStep(listener: (event: StepEvent) => void): () => void;
  /** The user chose a project near the clock, or in a notification. */
  onOpen(listener: (project: { id: string; name: string }) => void): () => void;
  onUpdate(listener: (view: UpdateView) => void): () => void;
}
