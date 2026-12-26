import { z } from 'zod';
import type { ErrorCode } from '../../core/errors';
import type { Skipped } from '../../core/git/completeRepo';
import type { Obstacle, RemoteInfo, Situation, Warning } from '../../core/projects/analyze';
import type { HistoryEntry } from '../../core/projects/history';
import type { PrivateFile } from '../../core/projects/privateFiles';
import type { Plan } from '../../core/projects/setup';
import type { Finding } from '../../core/security/findings';
import type { Remedy } from '../../core/security/remedy';
import type { PreviewFile, SendStep, SideStatus } from '../../core/sync/send';

/** Everything the interface may ask of the main process. Nothing else crosses the border. */

const line = (maximum: number): z.ZodString =>
  z
    .string()
    .max(maximum)
    .regex(/^\P{Cc}*$/u);
const id = z.uuid();
const byId = z.strictObject({ id });
const nothing = z.undefined();

export const identitySchema = z.strictObject({
  name: line(200).regex(/^[^<>]*[^<>\s][^<>]*$/),
  email: line(200).regex(/^[^<>\s]+$/),
});

export const settingsSchema = z.strictObject({
  version: z.literal(1),
  language: z.enum(['system', 'fr', 'en']),
  theme: z.enum(['system', 'petrole', 'brume', 'contraste']),
  mode: z.enum(['simple', 'advanced']),
  textSize: z.enum(['normal', 'large', 'larger']),
  /** Name and e-mail of the commits. null: what Git is configured with. */
  identity: identitySchema.nullable(),
  /** The first-run assistant went to its end. */
  welcomed: z.boolean(),
  /** The group each project is shown in. */
  groups: z.record(z.string(), line(60)),
});
export type Settings = z.infer<typeof settingsSchema>;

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
  exclusions: z.array(line(300).min(1)).max(500),
});
export type Choices = z.infer<typeof setupChoices>;

const token = z.string().min(1).max(4000);
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);

export const inputs = {
  'app.start': nothing,
  'app.settings': settingsSchema.omit({ version: true }).partial(),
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

  'projects.list': nothing,
  'project.summary': byId,
  /** Asks the servers whether they are ahead. */
  'project.check': byId,
  'project.open': byId,
  'project.send': z.strictObject({ id, message: z.string().max(20_000) }),
  'project.retry': byId,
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
    exclusions: z.array(line(300).min(1)).max(500),
  }),
  'project.keysChanged': byId,
  'project.analyze': byId,
  'project.connect': z.strictObject({
    id,
    public: publicChoice,
    confirmDiverged: z.boolean(),
  }),
  'project.remove': z.strictObject({ id, restoreGit: z.boolean() }),
  'project.folder': byId,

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
  systemLanguage: 'fr' | 'en';
  git: { version: string } | { failure: Failure };
  gitIdentity: { name: string; email: string } | null;
  /** session: this system has no keyring, so tokens are forgotten when the application closes. */
  tokens: 'protected' | 'session';
  /** Folders put back as they were after an interrupted setup. */
  restored: string[];
}

export interface AccountView {
  id: string;
  kind: 'forgejo' | 'github';
  url: string;
  login: string;
  allowInsecure: boolean;
  /** false: it must be entered again. */
  hasToken: boolean;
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
  /** A side whose last send failed can be tried again. */
  canRetry: boolean;
  hookRepaired: boolean;
  privateUrl: string;
  publicUrl: string | null;
  exclusions: string[];
  /** .git can become again what it was before the project was added. */
  replacedGit: boolean;
  /** What must be dealt with before the public side opens. */
  exposedFindings: Finding[];
  accepted: { fingerprint: string; rule: string; at: string }[];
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
}

export interface JournalEntry {
  id: string;
  at: string;
  action:
    | 'send'
    | 'retry'
    | 'add-project'
    | 'connect-public'
    | 'update-project'
    | 'remove-project'
    | 'remedy'
    | 'keys-changed'
    | 'add-account'
    | 'renew-account'
    | 'remove-account'
    | 'create-repository';
  project: string | null;
  outcome: 'ok' | 'partial' | 'failed' | 'cancelled';
  private: SideStatus | null;
  public: SideStatus | null;
  failure: Failure | null;
  commands: string[];
}

export interface Outputs {
  'app.start': StartInfo;
  'app.settings': Settings;
  'app.link': null;
  'accounts.list': AccountView[];
  'accounts.add': { account: AccountView; missing: string[] };
  'accounts.renew': { missing: string[] };
  'accounts.test': { login: string; missing: string[] };
  'accounts.remove': null;
  'accounts.repositories': RepositoryView[];
  'accounts.createRepository': RepositoryView;
  'accounts.chooseAuthority': string | null;
  'setup.choose': AnalysisView | null;
  'setup.analyze': AnalysisView;
  'setup.accept': AnalysisView;
  'setup.plan': Plan;
  'setup.add': { id: string };
  'setup.cancel': null;
  'projects.list': ProjectSummary[];
  'project.summary': ProjectSummary;
  'project.check': ProjectSummary;
  'project.open': ProjectDetails;
  'project.send': SendOutcome;
  'project.retry': SendOutcome;
  'project.cancel': null;
  'project.remedy': ProjectDetails;
  'project.revoke': ProjectDetails;
  'project.privateFiles': PrivateFile[];
  'project.history': HistoryEntry[];
  'project.update': ProjectDetails;
  'project.keysChanged': ProjectDetails;
  'project.analyze': AnalysisView;
  'project.connect': ProjectDetails;
  'project.remove': { kept: string[] };
  'project.folder': null;
  'journal.list': JournalEntry[];
  'journal.report': string;
  'journal.clear': null;
}

export type Answer<M extends Method> = { ok: Outputs[M] } | { failure: Failure };

/** Progress of a send. */
export interface StepEvent {
  id: string;
  step: SendStep;
}

/** What the preload script gives to the page. */
export interface Bridge {
  call(method: string, input: unknown): Promise<unknown>;
  onStep(listener: (event: StepEvent) => void): () => void;
}
