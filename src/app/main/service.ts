import { lstat, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SecretStore } from '../../core/credentials/secretStore';
import { DoublePushError } from '../../core/errors';
import { parseCommand, runCommands } from '../../core/projects/commands';
import { explainFile } from '../../core/projects/explain';
import { REMOTE, type Identities, type Identity } from '../../core/git/completeRepo';
import { assertGitVersion, commandLog, runGit } from '../../core/git/run';
import type { FileConflict } from '../../core/git/merge';
import { analyzeProject, type Analysis } from '../../core/projects/analyze';
import { exists, removeFolder } from '../../core/projects/copy';
import { findInstallers, install } from '../../core/projects/dependencies';
import { readHistory, sentTip, unsentCommits } from '../../core/projects/history';
import { useLinuxLineEndings } from '../../core/projects/portability';
import { listPrivateFiles } from '../../core/projects/privateFiles';
import { openProject, type Project } from '../../core/projects/project';
import { listProjects, type ProjectRecord } from '../../core/projects/record';
import {
  abandonRecovery,
  downloadProject,
  placeProject,
  resumeRecoveries,
  type Recovery,
} from '../../core/projects/recover';
import {
  acknowledgeExposure,
  addProject,
  connectPublic,
  describeSetup,
  recoverSetups,
  removeProject,
  type SetupChoices,
  type SetupContext,
} from '../../core/projects/setup';
import { updateProject } from '../../core/projects/update';
import { MASK, redactUrls } from '../../core/redact';
import { Allowances } from '../../core/security/allowances';
import { DenyList } from '../../core/security/denylist';
import type { Finding } from '../../core/security/findings';
import type { HookRunner } from '../../core/security/hookScript';
import { keepPrivate, remediesFor } from '../../core/security/remedy';
import {
  backupsFolder,
  listBackups,
  removeBackup,
  removeOldBackups,
} from '../../core/storage/backups';
import { projectStore } from '../../core/storage/projectStore';
import { commitTimes, waitingSince } from '../../core/projects/waiting';
import { privateDirectory, writeAtomic } from '../../core/storage/files';
import { publicPushUrl } from '../../core/sync/push';
import {
  finishInterrupted,
  readEnvValues,
  readMarked,
  readVersions,
  receiveAll,
  type Conflict,
  type ReceiveResult,
  type Resolution,
  type SideNews,
} from '../../core/sync/receive';
import {
  checkServers,
  lastSend,
  previewSend,
  retrySend,
  sendAll,
  type Preview,
  type SendResult,
  type Side,
  type SideResult,
} from '../../core/sync/send';
import type { Program } from '../../platform/programs';
import type { Installation } from '../../platform/installation';
import { findTools, toolProgram, type ToolKind } from '../../platform/tools';
import { Accounts, GITHUB_URL } from '../../services/accounts';
import type { UpdateSource } from '../../services/updates';
import { isRepositoryName, repositoryOf, type Repository } from '../../services/provider';
import {
  inputs,
  type AcceptedView,
  type AccountView,
  type AnalysisView,
  type Answer,
  type Choices,
  type Decision,
  type Failure,
  type FindingView,
  type Input,
  type JournalEntry,
  type Method,
  type Outputs,
  type ProjectDetails,
  type ProjectSummary,
  type ProtectionView,
  type PublicChoice,
  type ReceiveOutcome,
  type RepositoryView,
  type SendOutcome,
  type SideView,
  type StartInfo,
  type StepEvent,
  type UpdateView,
} from '../shared/contract';
import { translate, type Language, type TextKey } from '../../i18n';
import {
  applyProfile,
  exportProfile,
  parseProfile,
  parseTheme,
  type Automation,
  type Profile,
  type Settings,
} from '../shared/schema';
import {
  changedSections,
  isQuiet,
  resetSection,
  settingsFor,
  type NOTIFIED,
} from '../shared/settings';
import { quickMessage } from '../shared/message';
import { featureHandlers, type FeatureMethod } from './features';
import { exportBeforeSend, forgetDatabase } from './features/database';
import type { Handlers, Host } from './features/host';
import { Journal } from './journal';
import { SettingsFile } from './settings';
import { Updater } from './updater';

/** What only the desktop can do. Replaced in the tests. */
export interface Desktop {
  /** `start`: the folder shown first. */
  chooseFolder(start?: string): Promise<string | undefined>;
  /** Content of a small text file chosen by the user. */
  chooseCertificate(): Promise<string | undefined>;
  openFolder(folder: string): Promise<void>;
  /** Opens a text file, in the program the user has for that. */
  openText(file: string): Promise<void>;
  openLink(url: string): Promise<void>;
  chooseProgram(): Promise<string | undefined>;
  /** Files to attach to a version. Empty: the user gave up. */
  chooseFiles(start: string): Promise<string[]>;
  /** Starts a program that goes on without DoublePush. */
  start(program: Program, cwd: string): Promise<void>;
  /** Content of a small JSON file chosen by the user. */
  openDocument(): Promise<string | undefined>;
  /** false: the user gave up. */
  saveDocument(name: string, content: string): Promise<boolean>;
  /** The user is looking at the application: it tells things by itself. */
  isFocused(): boolean;
  /** Closes the application, installs what waits, and starts it again. */
  restart(): void;
  /** false: this system does not show notifications. */
  notify(title: string, text: string, project?: { id: string; name: string }): boolean;
}

export interface ServiceOptions {
  dataDirectory: string;
  configDirectory: string;
  secrets: SecretStore;
  tokens: StartInfo['tokens'];
  /** The programs Git starts: the pre-push check, and the relay that gives a token. */
  runner: HookRunner;
  credentialHelper: HookRunner;
  version: string;
  systemLanguage: Language;
  desktop: Desktop;
  onStep(event: StepEvent): void;
  /** How this copy was installed, and where the newer ones are. */
  installation: Installation;
  updates: UpdateSource;
  onUpdate(view: UpdateView): void;
  /** Something changed in the list of projects, as it was last seen. */
  onProjects?(projects: ProjectSummary[]): void;
  accounts?: (secrets: SecretStore) => Accounts;
}

interface Draft {
  analysis: Analysis;
  folder: string;
  /** Set when a public side is being added to this project. */
  projectId?: string;
}

interface AnalysisInput extends Omit<Draft, 'analysis'> {
  publicRemote?: string | null;
  allowances?: Allowances;
}

interface Downloaded {
  recovery: Recovery;
  url: string;
  account: string | null;
  parent?: string;
}

/** Conflicts being decided. Nothing of it is on the disk: receiving again finds them back. */
interface Undecided {
  pending: FileConflict[];
  conflicts: Conflict[];
  resolutions: Map<string, Resolution>;
}

const NO_AUTOMATION: Automation = { before: [], after: [] };
const MAXIMUM_EDITED = 4 * 1024 * 1024;

interface Sent {
  result: SendResult;
  commandFailure: SendOutcome['commandFailure'];
  databaseFailure: Failure | null;
}

const nothingSent = (): SendResult => ({
  private: { status: 'skipped' },
  public: { status: 'skipped' },
  skipped: [],
  excluded: [],
});

type Remembered = Partial<Record<Side, SideView>>;

/** Everything the interface can ask for, without depending on Electron. */
export class Service {
  private readonly options: ServiceOptions;
  private readonly settings: SettingsFile;
  private readonly journal: Journal;
  private readonly accounts: Accounts;
  private readonly context: SetupContext;
  private readonly restored: Promise<string[]>;
  private readonly seenTokens = new Set<string>();

  private draft: Draft | undefined;
  private downloaded: Downloaded | undefined;
  /** Read from a file, and not applied yet. */
  private profile: Profile | undefined;
  private readonly undecided = new Map<string, Undecided>();
  private setupControl: AbortController | undefined;
  private readonly sends = new Map<string, AbortController>();
  private readonly queues = new Map<string, Promise<unknown>>();
  /** What the servers answered last, and what was shown last. */
  private readonly answers = new Map<string, Remembered>();
  private readonly shown = new Map<string, ProjectDetails>();
  private readonly findings = new Map<string, Map<string, Finding>>();
  private readonly exposed = new Map<string, Finding[]>();
  /** What is shown near the clock. */
  private readonly known = new Map<string, ProjectSummary>();
  private readonly waiting = new Map<string, number>();
  private readonly reminded = new Map<string, number>();
  private readonly handlers: Handlers;
  readonly updater: Updater;

  constructor(options: ServiceOptions) {
    this.options = options;
    const { secrets, configDirectory, dataDirectory, runner } = options;
    const watched: SecretStore = {
      get: async (id) => {
        const token = await secrets.get(id);
        if (token !== undefined) this.seenTokens.add(token);
        return token;
      },
      set: (id, token) => {
        this.seenTokens.add(token);
        return secrets.set(id, token);
      },
      delete: (id) => secrets.delete(id),
    };
    this.settings = new SettingsFile(configDirectory);
    this.journal = new Journal(dataDirectory);
    this.accounts = options.accounts?.(watched) ?? new Accounts(configDirectory, watched);
    this.context = { dataDirectory, deny: new DenyList(), runner };
    this.updater = new Updater({
      version: options.version,
      installation: options.installation,
      source: options.updates,
      directory: path.join(dataDirectory, 'updates'),
      settings: this.settings,
      failure: (error) => this.failure(error),
      onFound: (version, isReady) => this.announceVersion(version, isReady),
      onChange: (view) => {
        options.onUpdate(view);
      },
    });
    this.handlers = { ...this.own, ...featureHandlers(this.host(watched)) };
    // Before anything else: folders left half changed by a crash come back as they were.
    this.restored = this.recoverAll();
    // Whoever needs it waits for it, and gets the error.
    this.restored.catch(() => undefined);
  }

  /** What the functions of "features" may use. */
  private host(secrets: SecretStore): Host {
    return {
      settings: this.settings,
      secrets,
      accounts: this.accounts,
      desktop: this.options.desktop,
      updater: this.updater,
      isBusy: () => this.busy,
      record: (id) => this.record(id),
      open: (id) => this.open(id),
      exclusive: (id, operation) => this.exclusive(id, operation),
      lasting: (id, operation) => this.lasting(id, operation),
      journaled: (action, project, operation, describe) =>
        this.journaled(action, project, operation, describe),
      servers: (project) => this.servers(project),
      identities: (project) => this.identities(project),
      view: (project, findings) => this.view(project, findings),
      outcome: (side) => this.outcome(side),
      failure: (error) => this.failure(error),
      text: (key) => this.text(key),
      language: () => this.language(),
    };
  }

  private async lasting<T>(id: string, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.sends.has(id)) throw new DoublePushError('locked', 'An operation is in progress.');
    const control = new AbortController();
    this.sends.set(id, control);
    try {
      return await this.exclusive(id, () => operation(control.signal));
    } finally {
      this.sends.delete(id);
    }
  }

  private async recoverAll(): Promise<string[]> {
    const { dataDirectory } = this.context;
    const restored = await recoverSetups(dataDirectory);
    await resumeRecoveries(await this.current());
    const { backupDays } = await this.settings.read();
    if (backupDays !== null) await removeOldBackups(dataDirectory, backupDays).catch(() => 0);
    return restored;
  }

  /** With what the user added to the forbidden list. Read each time: it must never be late. */
  private async current(): Promise<SetupContext> {
    const { forbidden } = await this.settings.read();
    return { ...this.context, deny: new DenyList(forbidden) };
  }

  /** True while leaving would interrupt something. */
  get busy(): boolean {
    return this.sends.size > 0 || this.setupControl !== undefined;
  }

  cancelAll(): void {
    this.setupControl?.abort();
    for (const control of this.sends.values()) control.abort();
  }

  /** The only entry point: the method and its input come from the interface, and are checked. */
  async call(method: string, input: unknown): Promise<Answer<Method>> {
    try {
      if (!Object.hasOwn(inputs, method))
        throw new DoublePushError('invalid-input', 'Unknown method.');
      const name = method as Method;
      const parsed = inputs[name].safeParse(input);
      if (!parsed.success) throw new DoublePushError('invalid-input', 'Invalid input.');
      if (name !== 'app.start' && name !== 'app.settings' && name !== 'app.link')
        await this.restored;
      const handler = this.handlers[name] as (value: unknown) => Promise<Outputs[Method]>;
      return { ok: await handler(parsed.data) };
    } catch (error) {
      return { failure: this.failure(error) };
    }
  }

  // --- Errors and texts ---------------------------------------------------------------------

  private clean(text: string): string {
    let result = redactUrls(text);
    for (const token of this.seenTokens) result = result.replaceAll(token, MASK);
    return result.replaceAll(os.homedir(), '~');
  }

  private failure(error: unknown): Failure {
    if (error instanceof DoublePushError)
      return { code: error.code, message: this.clean(error.message) };
    return {
      code: 'unknown',
      message: this.clean(error instanceof Error ? error.message : 'Unknown error'),
    };
  }

  private outcome(side: SideResult): { status: SideResult['status']; failure: Failure | null } {
    const { status, error } = side;
    return {
      status,
      failure: error ? { code: error.code, message: this.clean(error.message) } : null,
    };
  }

  /** Writes to the journal what an operation did, whatever its end. */
  private async journaled<T>(
    action: JournalEntry['action'],
    project: string | null,
    operation: (commands: string[]) => Promise<T>,
    describe: (result: T) => Partial<JournalEntry> = () => ({}),
  ): Promise<T> {
    const commands: string[] = [];
    const write = async (entry: Partial<JournalEntry>): Promise<void> => {
      try {
        await this.journal.add({
          action,
          project,
          outcome: 'ok',
          private: null,
          public: null,
          failure: null,
          ...entry,
          commands: commands.map((command) => this.clean(command)),
        });
      } catch {
        // A journal that cannot be written does not change what was done.
      }
    };
    try {
      const result = await commandLog.run(commands, () => operation(commands));
      await write(describe(result));
      return result;
    } catch (error) {
      const failure = this.failure(error);
      const outcome = failure.code === 'aborted' ? 'cancelled' : 'failed';
      await write({ outcome, failure });
      throw error;
    }
  }

  // --- Projects -----------------------------------------------------------------------------

  /** One operation at a time on a project: opening it already writes its settings. */
  private exclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(id) ?? Promise.resolve()).then(operation);
    this.queues.set(
      id,
      next.catch(() => undefined),
    );
    return next;
  }

  private async record(id: string): Promise<ProjectRecord> {
    const record = (await listProjects(this.options.dataDirectory)).find((item) => item.id === id);
    if (!record) throw new DoublePushError('invalid-input', 'Unknown project.');
    return record;
  }

  private async open(id: string): Promise<Project> {
    const record = await this.record(id);
    if (!(await exists(record.root)))
      throw new DoublePushError('folder-missing', 'The folder of the project was not found.');
    const language = await this.language();
    // The hook speaks the language of the interface.
    if (record.language !== language)
      await updateProject(this.options.dataDirectory, id, { language });
    const context = await this.current();
    const project = await openProject(id, context);
    if (!(await exists(project.store.receive))) return project;
    // The application stopped while files were being replaced: this comes before anything else.
    await this.journaled('receive', record.name, () => finishInterrupted(project));
    return openProject(id, context);
  }

  private async text(key: TextKey): Promise<string> {
    return translate(await this.language(), key);
  }

  private async language(): Promise<Language> {
    const { language } = await this.settings.read();
    return language === 'system' ? this.options.systemLanguage : language;
  }

  private remember(id: string, findings: readonly Finding[]): void {
    const known = this.findings.get(id) ?? new Map<string, Finding>();
    for (const finding of findings) known.set(finding.fingerprint, finding);
    this.findings.set(id, known);
  }

  private async view(project: Project, findings: readonly Finding[]): Promise<FindingView[]> {
    this.remember(project.record.id, findings);
    const tracked = new Set(findings.length === 0 ? [] : await project.repo.trackedPaths());
    return findings.map((finding) => ({ finding, remedies: remediesFor(finding, tracked) }));
  }

  private sideView(options: {
    failed: boolean;
    toSend: boolean;
    blocked: boolean;
    answer: SideView | undefined;
  }): SideView {
    const { failed, toSend, blocked, answer } = options;
    if (blocked) return { state: 'blocked', failure: null };
    if (failed) return { state: 'failed', failure: answer?.failure ?? null };
    if (answer) return answer;
    return { state: toSend ? 'to-send' : 'up-to-date', failure: null };
  }

  private async details(project: Project): Promise<ProjectDetails> {
    const { record, repo, complete, store } = project;
    const settings = await this.settings.read();
    const { groups, automation, databases } = settings;
    const preview: Preview = await previewSend(project);
    const last = await lastSend(project);
    const failed = last?.failed ?? [];
    const answer = this.answers.get(record.id) ?? {};

    const branch = await repo.branch();
    const privateTip = await sentTip(complete.git, REMOTE, await complete.branch());
    const privateHead = await complete.head();
    const privateUnsent = await unsentCommits(complete.git, privateHead, privateTip);
    const times = await commitTimes(complete.git, privateUnsent);
    let publicSide: SideView | null = null;
    let publicUrl: string | null = null;
    if (record.publicRemote !== null) {
      publicUrl = redactUrls(await publicPushUrl(repo, record.publicRemote));
      const tip = await sentTip(repo.git, record.publicRemote, branch);
      const unsent = await unsentCommits(repo.git, await repo.head(), tip);
      times.push(...(await commitTimes(repo.git, unsent)));
      publicSide = this.sideView({
        failed: failed.includes('public'),
        toSend: (preview.public?.length ?? 0) > 0 || unsent.size > 0,
        blocked:
          record.hold !== null || preview.findings.length > 0 || preview.checkError !== undefined,
        answer: answer.public,
      });
    }
    const changed = [...preview.private, ...(preview.public ?? [])].map((file) => file.path);
    const since = await waitingSince(project, changed, { times, lastSend: last?.at ?? null });
    if (since === undefined) this.waiting.delete(record.id);
    else this.waiting.set(record.id, since);

    const details: ProjectDetails = {
      id: record.id,
      name: record.name,
      root: record.root,
      group: groups[record.id] ?? '',
      branch,
      failure: null,
      changes: new Set(changed).size,
      private: this.sideView({
        failed: failed.includes('private'),
        toSend: preview.private.length > 0 || privateUnsent.size > 0 || privateHead === undefined,
        blocked: false,
        answer: answer.private,
      }),
      public: publicSide,
      lastSend: last?.at ?? null,
      exposed: record.hold !== null,
      busy: false,
      preview: { private: preview.private, public: preview.public },
      findings: await this.view(project, preview.findings),
      checkFailure: preview.checkError
        ? { ...preview.checkError, message: this.clean(preview.checkError.message) }
        : null,
      skipped: preview.skipped,
      traps: preview.traps,
      conflicts: this.undecided.get(record.id)?.conflicts ?? [],
      canRetry: failed.length > 0,
      hookRepaired: project.hookRepaired,
      privateUrl: record.privateUrl,
      publicUrl,
      exclusions: record.exclusions,
      forbidden: record.forbidden,
      automation: automation[record.id] ?? NO_AUTOMATION,
      database: databases[record.id]?.database ?? null,
      replacedGit: record.undo.replacedGit,
      exposedFindings: record.hold === null ? [] : await this.exposedIn(project),
      accepted: [...(await Allowances.load(store.allowances)).list()],
    };
    this.shown.set(record.id, details);
    this.tell(toSummary(details));
    return details;
  }

  /** Reads the online history. Slow, and it does not change: done once. */
  private async exposedIn(project: Project): Promise<Finding[]> {
    const { id, publicRemote } = project.record;
    const known = this.exposed.get(id);
    if (known) return known;
    const { stdout } = await project.repo.git([
      'for-each-ref',
      '--format=%(objectname)',
      `refs/remotes/${publicRemote ?? ''}/`,
    ]);
    const tips = stdout.toString('utf8').split('\n');
    const refs = tips.filter((oid) => oid !== '').map((oid) => ({ oid, name: 'history' }));
    const { blocking } = await (await project.guard()).checkOutgoing(refs, []);
    const exposed = blocking.filter((finding) => finding.barrier !== 'tracked-but-ignored');
    this.exposed.set(id, exposed);
    return exposed;
  }

  private tell(project: ProjectSummary): void {
    this.known.set(project.id, project);
    this.options.onProjects?.([...this.known.values()]);
  }

  private async unavailable(record: ProjectRecord, error: unknown): Promise<ProjectSummary> {
    const unknown: SideView = { state: 'offline', failure: null };
    const summary: ProjectSummary = {
      id: record.id,
      name: record.name,
      root: record.root,
      group: (await this.settings.read()).groups[record.id] ?? '',
      branch: record.branch,
      failure: this.failure(error),
      changes: 0,
      private: unknown,
      public: record.publicRemote === null ? null : unknown,
      lastSend: null,
      exposed: record.hold !== null,
      busy: false,
    };
    this.tell(summary);
    return summary;
  }

  private async summary(record: ProjectRecord): Promise<ProjectSummary> {
    const shown = this.shown.get(record.id);
    if (this.sends.has(record.id) && shown) return { ...toSummary(shown), busy: true };
    try {
      return await this.exclusive(record.id, async () =>
        toSummary(await this.details(await this.open(record.id))),
      );
    } catch (error) {
      return this.unavailable(record, error);
    }
  }

  private readonly refreshed = (id: string): Promise<ProjectDetails> =>
    this.exclusive(id, async () => this.details(await this.open(id)));

  private async servers(project: Project): Promise<ReturnType<Accounts['serversFor']>> {
    const { record, repo } = project;
    const url =
      record.publicRemote === null ? undefined : await publicPushUrl(repo, record.publicRemote);
    return this.accounts.serversFor(record, url, this.options.credentialHelper);
  }

  /**
   * The authors of the commits: that of the project, of the account, of the application, then of
   * Git. When there is none, an explanation rather than an obscure refusal.
   */
  private async identities(project: Project): Promise<Identities> {
    const { id, accounts, publicRemote } = project.record;
    const settings = await this.settings.read();
    const own = settings.projects[id]?.identity;
    const known = await this.accounts.list();
    const authorOf = (side: Side): Identity | undefined => {
      if (own !== undefined) return own ?? undefined;
      const account = known.find((item) => item.id === accounts[side]);
      return account?.identity ?? settings.identity ?? undefined;
    };
    const identities = { private: authorOf('private'), public: authorOf('public') };
    if (identities.private && (identities.public || publicRemote === null)) return identities;
    const name = await project.repo.config('user.name');
    const email = await project.repo.config('user.email');
    if (!name || !email)
      throw new DoublePushError('identity-missing', 'No name or e-mail for the commits.');
    return identities;
  }

  /** The commands the user typed for this project, then the send, then the other commands. */
  private async sendWithCommands(
    project: Project,
    options: {
      message: string;
      sides: 'both' | Side | undefined;
      withoutDatabase: boolean;
      signal: AbortSignal;
    },
  ): Promise<Sent> {
    const { id, root, publicRemote } = project.record;
    const { message, signal } = options;
    const settings = await this.settings.read();
    const { before, after } = settings.automation[id] ?? NO_AUTOMATION;
    const wanted = options.sides ?? settingsFor(settings, id).destination;
    let sides: Side[] = wanted === 'both' ? ['private', 'public'] : [wanted];
    const run = async (when: 'before' | 'after'): Promise<Sent['commandFailure']> => {
      const commands = when === 'before' ? before : after;
      if (commands.length === 0) return null;
      this.options.onStep({ id, step: `running-${when}` });
      try {
        await runCommands(root, commands, signal);
        return null;
      } catch (error) {
        const failure = this.failure(error);
        if (failure.code === 'aborted') throw error;
        return { when, failure };
      }
    };

    let commandFailure = await run('before');
    // It may have put other hooks in place, such as those of Husky.
    const current = before.length === 0 ? project : await this.open(id);
    const refused = commandFailure !== null && sides.includes('public') && publicRemote !== null;
    // Whatever was being checked is not known to be good: only the backup leaves.
    if (commandFailure !== null) sides = sides.filter((side) => side === 'private');
    if (settings.databases[id] && sides.includes('private') && !options.withoutDatabase)
      try {
        this.options.onStep({ id, step: 'exporting' });
        await exportBeforeSend(this.host(this.options.secrets), current, signal);
      } catch (error) {
        const databaseFailure = this.failure(error);
        if (databaseFailure.code === 'aborted') throw error;
        // The previous export is still there. The user decides whether to go on without a new one.
        return { result: nothingSent(), commandFailure, databaseFailure };
      }
    const result: SendResult =
      sides.length === 0
        ? nothingSent()
        : await sendAll(current, await this.servers(current), {
            message,
            sides,
            signal,
            identities: await this.identities(current),
            onStep: (step) => {
              this.options.onStep({ id, step });
            },
          });
    if (refused && commandFailure) {
      const { code, message: reason } = commandFailure.failure;
      result.public = { status: 'blocked', error: { code, message: reason } };
    }
    const states = [result.private.status, result.public.status];
    const isGood = !states.some((status) => isBad(status));
    if (commandFailure === null && isGood && states.includes('sent'))
      commandFailure = await run('after');
    return { result, commandFailure, databaseFailure: null };
  }

  // --- Notifications ------------------------------------------------------------------------

  /** Only when the user is not already looking. Nothing but the name of the project is told. */
  private async notify(
    id: string,
    name: string,
    event: (typeof NOTIFIED)[number],
    key: TextKey,
  ): Promise<void> {
    try {
      const settings = await this.settings.read();
      if (this.options.desktop.isFocused() || isQuiet(settings.quietHours)) return;
      if (settingsFor(settings, id).notifications[event])
        this.options.desktop.notify(name, await this.text(key), { id, name });
    } catch {
      // What was done does not depend on it.
    }
  }

  private async announceVersion(version: string, isReady: boolean): Promise<void> {
    const { quietHours } = await this.settings.read();
    // The page says it too.
    if (this.options.desktop.isFocused() || isQuiet(quietHours)) return;
    const key = isReady ? 'notify.update.ready' : 'notify.update.found';
    this.options.desktop.notify('DoublePush', translate(await this.language(), key, { version }));
  }

  // --- Near the clock -----------------------------------------------------------------------

  /** Looks at every project again, then reminds of those that have waited for too long. */
  async watch(now = Date.now()): Promise<void> {
    await this.restored;
    for (const { id, name } of await listProjects(this.options.dataDirectory)) {
      if (this.sends.has(id)) continue;
      const { failure } = await this.own['project.check']({ id });
      if (failure === null) await this.remind(id, name, now);
    }
  }

  private async remind(id: string, name: string, now: number): Promise<void> {
    const settings = await this.settings.read();
    const { reminderHours } = settingsFor(settings, id);
    const since = this.waiting.get(id);
    if (reminderHours === null || since === undefined) return;
    const delay = reminderHours * 3_600_000;
    if (now - since < delay || now - (this.reminded.get(id) ?? 0) < delay) return;
    if (this.options.desktop.isFocused() || isQuiet(settings.quietHours, new Date(now))) return;
    const text = await this.text('notify.reminder');
    if (this.options.desktop.notify(name, text, { id, name })) this.reminded.set(id, now);
  }

  /** From the icon near the clock. false: the user wants to see what leaves first. */
  async quickSend(id: string): Promise<boolean> {
    const own = settingsFor(await this.settings.read(), id);
    const summary = this.known.get(id);
    if (own.preview || !summary) return false;
    const message = quickMessage(own, summary, await this.text('sending.quick.message'));
    const answer = await this.call('project.send', { id, message });
    // Refused or not, the icon must say how the project is now.
    await this.call('project.summary', { id });
    if ('failure' in answer) return answer.failure.code === 'locked';
    return true;
  }

  // --- Settings -----------------------------------------------------------------------------

  /** Everything that depends on the forbidden list, brought up to date at once. */
  private async protectAll(): Promise<void> {
    for (const { id } of await listProjects(this.options.dataDirectory))
      // A project that cannot be opened cannot be sent either: its turn comes when it can.
      await this.exclusive(id, () => this.open(id)).catch(() => undefined);
  }

  private async adopt(update: (settings: Settings) => Settings): Promise<Settings> {
    const before = await this.settings.read();
    const next = await this.settings.change(update);
    if (before.forbidden.join('\n') !== next.forbidden.join('\n')) await this.protectAll();
    return next;
  }

  private async assertUnlocked(): Promise<void> {
    if ((await this.settings.read()).valuesLocked)
      throw new DoublePushError('values-locked', 'The settings forbid to display values.');
  }

  private async chooseFolder(): Promise<string | undefined> {
    const { projectsFolder } = await this.settings.read();
    return this.options.desktop.chooseFolder(projectsFolder ?? undefined);
  }

  private async startTool(kind: ToolKind, cwd: string, targets: readonly string[]): Promise<void> {
    const choice = (await this.settings.read())[kind];
    const program = choice && (await toolProgram(kind, choice));
    if (!program) throw new DoublePushError('program-missing', `No ${kind} was found.`);
    await this.options.desktop.start(
      { file: program.file, args: [...program.args, ...targets] },
      cwd,
    );
  }

  private async send(
    id: string,
    action: 'send' | 'retry',
    operation: (project: Project, control: AbortController) => Promise<Sent>,
  ): Promise<SendOutcome> {
    if (this.sends.has(id)) throw new DoublePushError('locked', 'A send is already in progress.');
    const control = new AbortController();
    this.sends.set(id, control);
    const { name } = await this.record(id);
    try {
      const outcome = await this.exclusive(id, () =>
        this.journaled(
          action,
          name,
          async (commands) => {
            const project = await this.open(id);
            const sent = await operation(project, control);
            const { result, commandFailure, databaseFailure } = sent;
            if (databaseFailure === null) this.answers.set(id, this.answersFrom(result));
            return {
              private: this.outcome(result.private),
              public: this.outcome(result.public),
              findings: await this.view(project, result.public.findings ?? []),
              skipped: result.skipped,
              excluded: result.excluded,
              commands: commands.map((command) => this.clean(command)),
              commandFailure,
              databaseFailure,
            } satisfies SendOutcome;
          },
          (result) => {
            const sides = [result.private, result.public];
            const bad = sides.filter(({ status }) => isBad(status));
            const asked = sides.filter(({ status }) => status !== 'skipped');
            const cancelled = sides.some(({ failure }) => failure?.code === 'aborted');
            const { commandFailure, databaseFailure } = result;
            if (databaseFailure) return { outcome: 'failed', failure: databaseFailure };
            return {
              outcome: cancelled
                ? 'cancelled'
                : bad.length === 0
                  ? commandFailure
                    ? 'partial'
                    : 'ok'
                  : bad.length < asked.length
                    ? 'partial'
                    : 'failed',
              private: result.private.status,
              public: result.public.status,
              failure:
                bad.find(({ failure }) => failure)?.failure ?? commandFailure?.failure ?? null,
            };
          },
        ),
      );
      const states = [outcome.private.status, outcome.public.status];
      if (
        outcome.databaseFailure ||
        outcome.commandFailure ||
        states.some((status) => isBad(status))
      )
        await this.notify(id, name, 'problem', 'notify.problem');
      else if (states.includes('sent')) await this.notify(id, name, 'sent', 'notify.sent');
      return outcome;
    } catch (error) {
      if (this.failure(error).code !== 'aborted')
        await this.notify(id, name, 'problem', 'notify.problem');
      throw error;
    } finally {
      this.sends.delete(id);
    }
  }

  // --- Receiving ----------------------------------------------------------------------------

  /** Where the copy of a file in conflict is, for the editor. */
  private editedFile(project: Project, conflict: FileConflict): string {
    // Always a text file: opening "app.js" or "run.bat" could start it instead.
    const name = `${path.posix.basename(conflict.path)}.txt`;
    return path.join(project.store.conflicts, conflict.id.slice(0, 16), name);
  }

  private conflictOf(id: string, conflict: string): FileConflict {
    const found = this.undecided.get(id)?.pending.find((item) => item.id === conflict);
    if (!found) throw new DoublePushError('project-changed', 'This conflict changed.');
    return found;
  }

  private async resolutionsOf(
    project: Project,
    decisions: Readonly<Record<string, Decision>>,
  ): Promise<Map<string, Resolution>> {
    const { id } = project.record;
    // The private side is decided first, then the public one: earlier answers still count.
    const resolutions = new Map(this.undecided.get(id)?.resolutions);
    for (const [conflict, decision] of Object.entries(decisions))
      if (decision.choice === 'edited') {
        const file = this.editedFile(project, this.conflictOf(id, conflict));
        if (!(await exists(file)))
          throw new DoublePushError('conflict-unresolved', 'This file was not opened.');
        if ((await lstat(file)).size > MAXIMUM_EDITED)
          throw new DoublePushError('invalid-input', 'This file is too large.');
        resolutions.set(conflict, { choice: 'edited', content: await readFile(file, 'utf8') });
      } else resolutions.set(conflict, decision);
    return resolutions;
  }

  private receiveOutcome(result: ReceiveResult, commands: readonly string[]): ReceiveOutcome {
    const shown = commands.map((command) => this.clean(command));
    if (result.status === 'conflicts')
      return { conflicts: result.conflicts, received: null, commands: shown };
    const side = ({
      status,
      error,
    }: SideNews): { status: typeof status; failure: Failure | null } => ({
      status,
      failure: error ? { code: error.code, message: this.clean(error.message) } : null,
    });
    const { changed, notices, aside, asideFolder, impossible, exposed } = result;
    return {
      conflicts: [],
      received: {
        private: side(result.private),
        public: side(result.public),
        changed,
        notices,
        aside,
        asideFolder,
        impossible,
        exposed: exposed.length > 0,
      },
      commands: shown,
    };
  }

  private async receive(
    id: string,
    decisions: Readonly<Record<string, Decision>>,
  ): Promise<ReceiveOutcome> {
    if (this.sends.has(id)) throw new DoublePushError('locked', 'An operation is in progress.');
    const control = new AbortController();
    this.sends.set(id, control);
    const { name } = await this.record(id);
    const operation = async (commands: string[]): Promise<ReceiveOutcome> => {
      const project = await this.open(id);
      const resolutions = await this.resolutionsOf(project, decisions);
      const { result, pending } = await receiveAll(project, await this.servers(project), {
        resolutions,
        messages: {
          local: await this.text('receive.commit.local'),
          merge: await this.text('receive.commit.merge'),
        },
        identities: await this.identities(project),
        signal: control.signal,
        onStep: (step) => {
          this.options.onStep({ id, step });
        },
      });
      if (result.status === 'conflicts')
        this.undecided.set(id, { pending, conflicts: result.conflicts, resolutions });
      else {
        this.undecided.delete(id);
        await removeFolder(project.store.conflicts);
        const answers: Remembered = {};
        for (const side of ['private', 'public'] as const)
          if (result[side].status === 'failed') {
            const { error } = result[side];
            const failure = error ? { ...error, message: this.clean(error.message) } : null;
            answers[side] = { state: 'offline', failure };
          }
        this.answers.set(id, answers);
        this.exposed.delete(id);
        // The protections follow what was received.
        await this.open(id);
      }
      return this.receiveOutcome(result, commands);
    };
    try {
      const outcome = await this.exclusive(id, () =>
        this.journaled('receive', name, operation, ({ received }) => {
          const sides = received ? [received.private, received.public] : [];
          const failed = sides.filter(({ status }) => status === 'failed');
          const asked = sides.filter(({ status }) => status !== 'skipped');
          return {
            outcome:
              received === null
                ? 'waiting'
                : failed.length === 0
                  ? 'ok'
                  : failed.length < asked.length
                    ? 'partial'
                    : 'failed',
            failure: failed[0]?.failure ?? null,
          };
        }),
      );
      const { received } = outcome;
      if (received === null) await this.notify(id, name, 'received', 'notify.conflicts');
      else if (received.private.status === 'received' || received.public.status === 'received')
        await this.notify(id, name, 'received', 'notify.received');
      return outcome;
    } finally {
      this.sends.delete(id);
    }
  }

  // --- Recovering a project -----------------------------------------------------------------

  private currentDownload(): Downloaded {
    if (!this.downloaded)
      throw new DoublePushError('project-changed', 'Choose the private repository again.');
    return this.downloaded;
  }

  private async dropDownload(): Promise<void> {
    const { downloaded } = this;
    this.downloaded = undefined;
    if (downloaded) await abandonRecovery(this.context.dataDirectory, downloaded.recovery.id);
  }

  private answersFrom(result: SendResult): Remembered {
    const remembered: Remembered = {};
    for (const side of ['private', 'public'] as const) {
      const { status, failure } = this.outcome(result[side]);
      if (status === 'behind' || status === 'failed') remembered[side] = { state: status, failure };
      // Found in the commits to be sent, which the preview does not read.
      if (status === 'blocked') remembered[side] = { state: 'blocked', failure };
    }
    return remembered;
  }

  private readonly forget = (id: string): void => {
    this.undecided.delete(id);
    for (const map of [this.answers, this.shown, this.findings, this.exposed, this.queues])
      map.delete(id);
    for (const map of [this.known, this.waiting, this.reminded]) map.delete(id);
    this.options.onProjects?.([...this.known.values()]);
  };

  // --- Adding a project ---------------------------------------------------------------------

  private async analysisView(analysis: Analysis): Promise<AnalysisView> {
    const { gitignore, publicRemote } = analysis;
    return {
      root: analysis.root,
      name: analysis.suggested?.name ?? analysis.name,
      situation: analysis.situation,
      hasGitFolder: analysis.hasGitFolder,
      branch: analysis.branch,
      remotes: analysis.remotes,
      publicRemote: publicRemote ?? null,
      obstacles: analysis.obstacles,
      warnings: analysis.warnings,
      privateFindings: analysis.privateFindings,
      exposedFindings: analysis.exposedFindings,
      unpublishedCommits: analysis.unpublishedCommits,
      gitignore: gitignore ?? null,
      defaultExclusions: analysis.suggested?.exclusions ?? (await this.settings.read()).exclusions,
    };
  }

  /** Looks at a folder the user chose. The page never names a folder itself. */
  /** The last one asked for wins: the control is there before anything is read. */
  private async analyze(
    prepare: () => AnalysisInput | Promise<AnalysisInput>,
  ): Promise<AnalysisView> {
    this.setupControl?.abort();
    const control = new AbortController();
    this.setupControl = control;
    try {
      const { publicRemote, allowances, ...base } = await prepare();
      const { dataDirectory, deny } = await this.current();
      const { signal } = control;
      const { folder } = base;
      const analysis = await analyzeProject({
        folder,
        dataDirectory,
        deny,
        signal,
        publicRemote,
        allowances,
      });
      if (signal.aborted) throw new DoublePushError('aborted', 'The operation was cancelled.');
      this.draft = { ...base, analysis };
      return await this.analysisView(analysis);
    } finally {
      if (this.setupControl === control) this.setupControl = undefined;
    }
  }

  private currentDraft(): Draft {
    if (!this.draft) throw new DoublePushError('project-changed', 'Choose the folder again.');
    return this.draft;
  }

  private async publicTarget(
    choice: PublicChoice,
    analysis: Analysis,
  ): Promise<{ url: string; account: string | undefined } | undefined> {
    if (choice.kind === 'none') return undefined;
    if (choice.kind === 'address') return { url: choice.url, account: choice.account ?? undefined };
    const url = analysis.publicRemote?.url;
    if (url === undefined) throw new DoublePushError('invalid-input', 'There is no such remote.');
    return { url, account: (await this.accounts.matching(url))?.id };
  }

  private async toChoices(choices: Choices, analysis: Analysis): Promise<SetupChoices> {
    const target = await this.publicTarget(choices.public, analysis);
    const used = [choices.private.account, target?.account];
    const agreed = (await this.accounts.list()).some(
      (account) => used.includes(account.id) && account.allowInsecure,
    );
    return {
      name: choices.name.trim(),
      privateUrl: choices.private.url,
      privateAccount: choices.private.account ?? undefined,
      privateConfirmed: choices.private.confirmed,
      privateOnly: target === undefined,
      publicUrl: choices.public.kind === 'address' ? target?.url : undefined,
      publicAccount: target?.account,
      allowInsecure: choices.allowInsecure || agreed,
      confirmDiverged: choices.confirmDiverged,
      exclusions: choices.exclusions,
      gitignore: choices.gitignore ?? undefined,
      language: await this.language(),
    };
  }

  /** Said by the server when it can be asked, by the user otherwise. */
  private async assertPrivateChoice({ private: side }: Choices): Promise<void> {
    if (side.account === null) {
      if (side.confirmed) return;
      throw new DoublePushError('not-private', 'The user must state that it is private.');
    }
    const reference = repositoryOf(side.url);
    if (!reference) throw new DoublePushError('invalid-input', 'Invalid address.');
    const { provider } = await this.accounts.provider(side.account);
    if ((await provider.readVisibility(reference)) !== 'private')
      throw new DoublePushError('not-private', 'This repository is not private.');
  }

  private async setupContext(target: {
    url: string | undefined;
    account: string | undefined;
  }): Promise<{ context: SetupContext; end: () => void }> {
    const { url, account } = target;
    const publicAccess =
      url !== undefined && account !== undefined
        ? await this.accounts.publicAccess(account, url, this.options.credentialHelper)
        : undefined;
    const context = await this.current();
    const control = new AbortController();
    this.setupControl = control;
    return {
      context: { ...context, signal: control.signal, publicAccess },
      end: () => {
        this.setupControl = undefined;
      },
    };
  }

  // --- Accounts -----------------------------------------------------------------------------

  private async accountViews(): Promise<AccountView[]> {
    const records = await listProjects(this.options.dataDirectory);
    return Promise.all(
      (await this.accounts.list()).map(
        async ({ id, kind, url, login, allowInsecure, identity }) => ({
          id,
          kind,
          url,
          login,
          allowInsecure,
          hasToken: await this.accounts.hasToken(id),
          identity,
          projects: records
            .filter(({ accounts }) => accounts.private === id || accounts.public === id)
            .map(({ name }) => name),
        }),
      ),
    );
  }

  private async report(): Promise<string> {
    const { version } = this.options;
    const git = await assertGitVersion(os.homedir()).catch(() => 'missing');
    const entries = (await this.journal.list()).slice(0, 50);
    const names = [...new Set(entries.map((entry) => entry.project))];
    // Neither names, nor addresses: this text is meant to be posted in public.
    const anonymous = (text: string): string =>
      text
        .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<address>')
        .replace(/[^\s@'"]+@[^\s@'":]+(:\S+)?/g, '<address>')
        .replace(/(?:[A-Z]:\\|~|\/)(?:[^\s:'"]*[\\/])[^\s:'"]*/g, '<path>');
    const lines = entries.map((entry) => {
      const project = entry.project === null ? '' : ` project ${names.indexOf(entry.project) + 1},`;
      const sides = [entry.private, entry.public]
        .map((status, index) =>
          status ? ` ${index === 0 ? 'private' : 'public'}: ${status},` : '',
        )
        .join('');
      const failure = entry.failure
        ? ` ${entry.failure.code} (${anonymous(entry.failure.message)})`
        : '';
      return `- ${entry.at} ${entry.action}:${project}${sides} ${entry.outcome}${failure}`;
    });
    return [
      `DoublePush ${version}, ${process.platform} ${process.arch}, Git ${git}`,
      ...lines,
      '',
    ].join('\n');
  }

  // --- Methods ------------------------------------------------------------------------------

  private readonly own: Omit<Handlers, FeatureMethod> = {
    'app.start': async () => {
      const { version, systemLanguage, tokens } = this.options;
      const home = os.homedir();
      const configured = async (name: string): Promise<string> =>
        (await runGit(['config', '--get', name], { cwd: home, okCodes: [1] })).stdout
          .toString('utf8')
          .trim();
      let git: StartInfo['git'];
      let gitIdentity: StartInfo['gitIdentity'] = null;
      try {
        git = { version: await assertGitVersion(home) };
        const [name, email] = [await configured('user.name'), await configured('user.email')];
        if (name !== '' && email !== '') gitIdentity = { name, email };
      } catch (error) {
        git = { failure: this.failure(error) };
      }
      const platforms: Partial<Record<NodeJS.Platform, StartInfo['platform']>> = {
        win32: 'windows',
        linux: 'linux',
      };
      return {
        version,
        platform: platforms[process.platform] ?? 'other',
        settings: await this.settings.read(),
        systemLanguage,
        git,
        gitIdentity,
        tokens,
        restored: 'failure' in git ? [] : await this.restored,
      };
    },
    'app.settings': (change) =>
      this.settings.change((settings) => ({ ...settings, ...definedOnly(change) })),
    'app.link': async (link) => {
      await this.options.desktop.openLink(linkOf(link));
      return null;
    },

    'app.files': async ({ exclusions, forbidden, everywhere }) =>
      this.journaled('files-update', null, async () => {
        const { dataDirectory } = this.options;
        const before = (await this.settings.read()).exclusions;
        const next = await this.adopt((settings) => ({ ...settings, exclusions, forbidden }));
        if (!everywhere) return next;
        const added = exclusions.filter((item) => !before.includes(item));
        const removed = before.filter((item) => !exclusions.includes(item));
        for (const record of await listProjects(dataDirectory)) {
          const kept = record.exclusions.filter((item) => !removed.includes(item));
          const own = [...new Set([...kept, ...added])];
          if (own.join('\n') === record.exclusions.join('\n') || !(await exists(record.root)))
            continue;
          await this.exclusive(record.id, () =>
            updateProject(dataDirectory, record.id, { exclusions: own }),
          );
        }
        return next;
      }),
    'app.reset': ({ section }) => this.adopt((settings) => resetSection(settings, section)),
    'app.tools': async () => ({
      editor: await findTools('editor'),
      terminal: await findTools('terminal'),
    }),
    'app.tool': async ({ kind, choice }) => {
      let program: Settings['editor'] = null;
      if (choice.to === 'known') {
        if (!(await findTools(kind)).some(({ id }) => id === choice.id))
          throw new DoublePushError('program-missing', 'This program is not installed.');
        program = { id: choice.id };
      } else if (choice.to === 'custom') {
        const file = await this.options.desktop.chooseProgram();
        if (file === undefined) return this.settings.read();
        program = { file };
        if (!(await toolProgram(kind, program)))
          throw new DoublePushError('program-missing', 'This file is not a program.');
      }
      return this.settings.change((settings) => ({ ...settings, [kind]: program }));
    },
    'app.projectsFolder': async ({ action }) => {
      let projectsFolder: string | null = null;
      if (action === 'choose') {
        const chosen = await this.chooseFolder();
        if (chosen === undefined) return this.settings.read();
        projectsFolder = chosen;
      }
      return this.settings.change((settings) => ({ ...settings, projectsFolder }));
    },
    'app.notify': async () =>
      this.options.desktop.notify('DoublePush', await this.text('notify.test')),

    'theme.import': async () => {
      const text = await this.options.desktop.openDocument();
      if (text === undefined) return null;
      const theme = parseTheme(text);
      if (!theme) throw new DoublePushError('invalid-file', 'This file is not a theme.');
      return theme;
    },
    'theme.export': (theme) =>
      this.options.desktop.saveDocument(
        `${fileName(theme.nom)}.json`,
        JSON.stringify(theme, null, 2) + '\n',
      ),
    'profile.export': async () =>
      this.options.desktop.saveDocument(
        'doublepush-settings.json',
        exportProfile(await this.settings.read()),
      ),
    'profile.choose': async () => {
      const text = await this.options.desktop.openDocument();
      if (text === undefined) return null;
      this.profile = parseProfile(text);
      if (!this.profile) throw new DoublePushError('invalid-file', 'These are not settings.');
      const settings = await this.settings.read();
      return { sections: changedSections(settings, applyProfile(settings, this.profile)) };
    },
    'profile.apply': async () => {
      const { profile } = this;
      if (!profile) throw new DoublePushError('invalid-file', 'Choose the file again.');
      this.profile = undefined;
      return this.adopt((settings) => applyProfile(settings, profile));
    },

    'backups.list': () => listBackups(this.options.dataDirectory),
    'backups.remove': async (backup) => {
      const { dataDirectory } = this.options;
      await this.journaled('remove-backup', null, () => removeBackup(dataDirectory, backup));
      return listBackups(dataDirectory);
    },
    'backups.open': async () => {
      const folder = backupsFolder(this.options.dataDirectory);
      await privateDirectory(folder);
      await this.options.desktop.openFolder(folder);
      return null;
    },

    'security.check': async () => {
      const views: ProtectionView[] = [];
      for (const { id, name } of await listProjects(this.options.dataDirectory))
        try {
          const { hookRepaired } = await this.exclusive(id, () => this.open(id));
          views.push({ id, name, state: hookRepaired ? 'repaired' : 'intact', failure: null });
        } catch (error) {
          views.push({ id, name, state: 'unavailable', failure: this.failure(error) });
        }
      return views;
    },
    'security.accepted': async () => {
      const { dataDirectory } = this.options;
      const views: AcceptedView[] = [];
      for (const { id, name } of await listProjects(dataDirectory))
        for (const item of (
          await Allowances.load(projectStore(dataDirectory, id).allowances)
        ).list())
          views.push({ project: { id, name }, ...item });
      return views.sort((a, b) => b.at.localeCompare(a.at));
    },

    'accounts.list': () => this.accountViews(),
    'accounts.add': async (input) => {
      const { account, test } = await this.journaled('add-account', null, () =>
        this.accounts.add({
          kind: input.kind,
          url: input.url,
          token: input.token,
          allowInsecure: input.allowInsecure,
          ...(input.authority === null ? {} : { authority: input.authority }),
        }),
      );
      const view = (await this.accountViews()).find((item) => item.id === account.id);
      if (!view) throw new Error('The account was not saved.');
      return { account: view, missing: test.missing };
    },
    'accounts.renew': async ({ id, token }) => {
      const test = await this.journaled('renew-account', null, () =>
        this.accounts.renew(id, token),
      );
      this.answers.clear();
      return { missing: test.missing };
    },
    'accounts.test': async ({ id }) => (await this.accounts.provider(id)).provider.test(),
    'accounts.remove': async ({ id }) => {
      await this.journaled('remove-account', null, () => this.accounts.remove(id));
      return null;
    },
    'accounts.identity': async ({ id, identity }) => {
      await this.accounts.setIdentity(id, identity);
      return null;
    },
    'accounts.repositories': async ({ id }) =>
      (await (await this.accounts.provider(id)).provider.list())
        .filter((repository) => repository.canPush && !repository.archived)
        .map(repositoryView),
    'accounts.createRepository': ({ id, name, private: isPrivate }) =>
      this.journaled('create-repository', null, async () => {
        if (!isRepositoryName(name))
          throw new DoublePushError('invalid-input', 'Invalid repository name.');
        const { provider } = await this.accounts.provider(id);
        return repositoryView(await provider.create({ name, private: isPrivate }));
      }),
    'accounts.chooseAuthority': async () => {
      const text = await this.options.desktop.chooseCertificate();
      if (text === undefined) return null;
      if (!text.includes('-----BEGIN CERTIFICATE-----') || text.includes('PRIVATE KEY'))
        throw new DoublePushError('invalid-input', 'This file is not a certificate.');
      return text;
    },

    'setup.choose': async () => {
      const folder = await this.chooseFolder();
      return folder === undefined ? null : this.analyze(() => ({ folder }));
    },
    'setup.analyze': ({ publicRemote }) => {
      const { analysis, ...base } = this.currentDraft();
      return this.analyze(() => ({ ...base, publicRemote, allowances: analysis.allowances }));
    },
    'setup.accept': async ({ fingerprint }) => {
      const { analysis, ...base } = this.currentDraft();
      const finding = [...analysis.privateFindings, ...analysis.exposedFindings].find(
        (item) => item.fingerprint === fingerprint,
      );
      if (!finding) throw new DoublePushError('project-changed', 'This content changed.');
      await analysis.allowances.accept(finding);
      const publicRemote = analysis.publicRemote?.name ?? null;
      return this.analyze(() => ({ ...base, publicRemote, allowances: analysis.allowances }));
    },
    'setup.plan': async (choices) => {
      const { analysis } = this.currentDraft();
      return describeSetup(analysis, await this.toChoices(choices, analysis));
    },
    'setup.add': async (input) => {
      const { analysis } = this.currentDraft();
      return this.journaled('add-project', input.name, async () => {
        await this.assertPrivateChoice(input);
        const choices = await this.toChoices(input, analysis);
        const target = await this.publicTarget(input.public, analysis);
        const { context, end } = await this.setupContext({
          url: target?.url,
          account: target?.account,
        });
        try {
          const { record } = await addProject(analysis, choices, context);
          this.draft = undefined;
          return { id: record.id };
        } finally {
          end();
        }
      });
    },
    'setup.cancel': () => {
      this.setupControl?.abort();
      this.draft = undefined;
      return Promise.resolve(null);
    },

    'recover.download': async ({ url, account, allowInsecure }) => {
      await this.dropDownload();
      const agreed =
        allowInsecure ||
        (await this.accounts.list()).some((item) => item.id === account && item.allowInsecure);
      return this.journaled('recover-project', null, async () => {
        const { context, end } = await this.setupContext({
          url: account === null ? undefined : url,
          account: account ?? undefined,
        });
        try {
          const { publicAccess: access, ...rest } = context;
          const recovery = await downloadProject(
            { privateUrl: url, allowInsecure: agreed, access },
            rest,
          );
          this.downloaded = { recovery, url, account };
          const { suggested, branch, files, invalidProjectFile, impossible } = recovery;
          return {
            name: suggested?.name ?? repositoryOf(url)?.name ?? '',
            branch,
            files,
            publicUrl: suggested?.publicUrl ?? null,
            invalidProjectFile,
            impossible,
          };
        } finally {
          end();
        }
      });
    },
    'recover.choose': async () => {
      const downloaded = this.currentDownload();
      const folder = await this.chooseFolder();
      if (folder !== undefined) downloaded.parent = folder;
      return downloaded.parent ?? null;
    },
    'recover.place': async (input) => {
      const { recovery, account, parent } = this.currentDownload();
      if (parent === undefined) throw new DoublePushError('invalid-input', 'No destination.');
      const choice = input.public;
      const suggested = recovery.suggested?.publicUrl;
      if (choice.kind === 'remote' && !suggested)
        throw new DoublePushError('invalid-input', 'There is no such address.');
      const publicUrl =
        choice.kind === 'none' ? null : choice.kind === 'remote' ? suggested : choice.url;
      const publicAccount =
        choice.kind === 'address'
          ? choice.account
          : choice.kind === 'remote' && suggested
            ? (await this.accounts.matching(suggested))?.id
            : undefined;
      return this.journaled('recover-project', input.name, async () => {
        const { context, end } = await this.setupContext({
          url: publicUrl ?? undefined,
          account: publicAccount ?? undefined,
        });
        try {
          const { record } = await placeProject(
            recovery.id,
            {
              name: input.name.trim(),
              parent,
              folder: input.folder,
              publicUrl: publicUrl ?? null,
              privateAccount: account ?? undefined,
              publicAccount: publicAccount ?? undefined,
              privateConfirmed: input.confirmed,
              confirmDiverged: input.confirmDiverged,
              exclusions: (await this.settings.read()).exclusions,
              language: await this.language(),
            },
            context,
          );
          this.downloaded = undefined;
          return { id: record.id };
        } finally {
          end();
        }
      });
    },
    'recover.cancel': async () => {
      this.setupControl?.abort();
      await this.dropDownload();
      return null;
    },

    'projects.list': async () => {
      const records = await listProjects(this.options.dataDirectory);
      const results = new Map<string, ProjectSummary>();
      const waiting = [...records];
      const work = async (): Promise<void> => {
        for (let record = waiting.shift(); record; record = waiting.shift())
          results.set(record.id, await this.summary(record));
      };
      await Promise.all([work(), work(), work(), work()]);
      return records.map(({ id }) => results.get(id)).filter((item) => item !== undefined);
    },
    'project.summary': async ({ id }) => this.summary(await this.record(id)),
    'project.check': async ({ id }) => {
      const record = await this.record(id);
      if (this.sends.has(id)) return this.summary(record);
      try {
        return await this.exclusive(id, async () => {
          const project = await this.open(id);
          const states = await checkServers(project, await this.servers(project));
          const answers: Remembered = {};
          for (const side of ['private', 'public'] as const) {
            const state = states[side];
            if (!state) continue;
            if ('error' in state)
              answers[side] = {
                state: 'offline',
                failure: { ...state.error, message: this.clean(state.error.message) },
              };
            else if (state.relation === 'behind' || state.relation === 'diverged')
              answers[side] = { state: 'behind', failure: null };
          }
          // Refused commits stay refused, whatever the server answers.
          const former = this.answers.get(id)?.public;
          if (former?.state === 'blocked') answers.public ??= former;
          this.answers.set(id, answers);
          return toSummary(await this.details(project));
        });
      } catch (error) {
        return this.unavailable(record, error);
      }
    },
    'project.open': ({ id }) => {
      const shown = this.shown.get(id);
      return this.sends.has(id) && shown
        ? Promise.resolve({ ...shown, busy: true })
        : this.refreshed(id);
    },
    'project.send': ({ id, message, sides, withoutDatabase = false }) =>
      this.send(id, 'send', (project, { signal }) =>
        this.sendWithCommands(project, { message, sides, withoutDatabase, signal }),
      ),
    'project.retry': ({ id }) =>
      this.send(id, 'retry', async (project, { signal }) => ({
        result: await retrySend(project, await this.servers(project), {
          signal,
          onStep: (step) => {
            this.options.onStep({ id, step });
          },
        }),
        commandFailure: null,
        databaseFailure: null,
      })),
    'project.receive': ({ id, decisions }) => this.receive(id, decisions),
    'project.leaveConflicts': ({ id }) =>
      this.exclusive(id, async () => {
        this.undecided.delete(id);
        await removeFolder(projectStore(this.options.dataDirectory, id).conflicts);
        return null;
      }),
    'project.conflictTexts': ({ id, conflict }) =>
      this.exclusive(id, async () => {
        const project = await this.open(id);
        const found = this.conflictOf(id, conflict);
        const { conflicts } = this.undecided.get(id) ?? { conflicts: [] };
        if (conflicts.find((item) => item.id === conflict)?.private !== false)
          await this.assertUnlocked();
        return readVersions(project, found);
      }),
    'project.conflictKey': ({ id, conflict, key }) =>
      this.exclusive(id, async () => {
        await this.assertUnlocked();
        return readEnvValues(await this.open(id), this.conflictOf(id, conflict), key);
      }),
    'project.conflictEditor': ({ id, conflict: wanted }) =>
      this.exclusive(id, async () => {
        const project = await this.open(id);
        const conflict = this.conflictOf(id, wanted);
        const file = this.editedFile(project, conflict);
        // Opened again: what was already typed stays.
        if (!(await exists(file))) {
          const labels = {
            mine: await this.text('conflict.mine'),
            theirs: await this.text('conflict.theirs'),
          };
          await privateDirectory(path.dirname(file));
          await writeAtomic(file, await readMarked(project, conflict, labels));
        }
        const { editor } = await this.settings.read();
        if (editor) await this.startTool('editor', path.dirname(file), [file]);
        else await this.options.desktop.openText(file);
        return null;
      }),
    'project.lineEndings': ({ id }) =>
      this.exclusive(id, async () => {
        const project = await this.open(id);
        const { traps } = await previewSend(project);
        const files = traps.find(({ kind }) => kind === 'env-line-endings')?.files ?? [];
        await useLinuxLineEndings(project.repo.root, files);
        return this.details(project);
      }),
    'project.installers': async ({ id }) => findInstallers((await this.record(id)).root),
    'project.install': async ({ id, installer }) => {
      const { root, name } = await this.record(id);
      if (this.sends.has(id)) throw new DoublePushError('locked', 'An operation is in progress.');
      const control = new AbortController();
      this.sends.set(id, control);
      try {
        await this.journaled('install', name, () => install(root, installer, control.signal));
      } finally {
        this.sends.delete(id);
      }
      return null;
    },
    'project.cancel': ({ id }) => {
      this.sends.get(id)?.abort();
      return Promise.resolve(null);
    },
    'project.remedy': ({ id, fingerprint, remedy }) =>
      this.exclusive(id, async () => {
        const project = await this.open(id);
        const finding = this.findings.get(id)?.get(fingerprint);
        if (!finding) throw new DoublePushError('project-changed', 'This content changed.');
        await this.journaled('remedy', project.record.name, async () => {
          if (remedy === 'accept')
            await (await Allowances.load(project.store.allowances)).accept(finding);
          else await keepPrivate(project.repo, finding);
        });
        this.answers.delete(id);
        return this.details(project);
      }),
    'project.revoke': ({ id, fingerprint }) =>
      this.exclusive(id, async () => {
        const project = await this.open(id);
        await (await Allowances.load(project.store.allowances)).revoke(fingerprint);
        return this.details(project);
      }),
    'project.privateFiles': ({ id }) =>
      this.exclusive(id, async () => listPrivateFiles(await this.open(id))),
    'project.history': ({ id }) => this.exclusive(id, async () => readHistory(await this.open(id))),
    'project.update': ({ id, name, group, exclusions, forbidden }) =>
      this.exclusive(id, async () => {
        await this.journaled('update-project', name, () =>
          updateProject(this.options.dataDirectory, id, {
            name: name.trim(),
            exclusions,
            forbidden,
          }),
        );
        await this.settings.change((settings) => ({
          ...settings,
          groups:
            group.trim() === ''
              ? without(settings.groups, id)
              : { ...settings.groups, [id]: group.trim() },
        }));
        return this.details(await this.open(id));
      }),
    'project.choices': async ({ id, choices }) => {
      await this.record(id);
      const own = definedOnly(choices);
      return this.settings.change((settings) => ({
        ...settings,
        projects:
          Object.keys(own).length === 0
            ? without(settings.projects, id)
            : { ...settings.projects, [id]: own },
      }));
    },
    'project.automation': ({ id, automation }) =>
      this.exclusive(id, async () => {
        for (const line of [...automation.before, ...automation.after]) parseCommand(line);
        const project = await this.open(id);
        await this.settings.change((settings) => ({
          ...settings,
          automation: { ...settings.automation, [id]: automation },
        }));
        return this.details(project);
      }),
    'project.explain': ({ id, path: file }) =>
      this.exclusive(id, async () => explainFile(await this.open(id), file)),
    'project.tool': async ({ id, kind }) => {
      const { root } = await this.record(id);
      await this.startTool(kind, root, kind === 'editor' ? [root] : []);
      return null;
    },
    'project.keysChanged': ({ id }) =>
      this.exclusive(id, async () => {
        const { name } = await this.record(id);
        await this.journaled('keys-changed', name, async () =>
          acknowledgeExposure(id, await this.current()),
        );
        this.exposed.delete(id);
        return this.details(await this.open(id));
      }),
    'project.analyze': ({ id }) =>
      this.analyze(async () => {
        const { root } = await this.record(id);
        const store = projectStore(this.options.dataDirectory, id);
        return { folder: root, projectId: id, allowances: await Allowances.load(store.allowances) };
      }),
    'project.connect': ({ id, public: choice, confirmDiverged }) =>
      this.exclusive(id, async () => {
        const { analysis, projectId } = this.currentDraft();
        if (projectId !== id)
          throw new DoublePushError('project-changed', 'Another project was analysed.');
        const { name } = await this.record(id);
        await this.journaled('connect-public', name, async () => {
          const target = await this.publicTarget(choice, analysis);
          if (!target) throw new DoublePushError('invalid-input', 'No public repository.');
          const { context, end } = await this.setupContext({ ...target });
          try {
            await connectPublic(analysis, { id, ...target, confirmDiverged }, context);
          } finally {
            end();
          }
          // The file that travels with the project now has a public address.
          await updateProject(this.options.dataDirectory, id, {});
        });
        this.draft = undefined;
        this.forget(id);
        return this.details(await this.open(id));
      }),
    'project.remove': async ({ id, restoreGit }) => {
      const { name } = await this.record(id);
      const result = await this.exclusive(id, () =>
        this.journaled('remove-project', name, () =>
          removeProject(this.options.dataDirectory, id, { restoreGit }),
        ),
      );
      this.forget(id);
      await this.settings.change((settings) => ({
        ...settings,
        groups: without(settings.groups, id),
        projects: without(settings.projects, id),
        automation: without(settings.automation, id),
        databases: without(settings.databases, id),
      }));
      await forgetDatabase(this.options, id);
      return result;
    },
    'project.folder': async ({ id }) => {
      await this.options.desktop.openFolder((await this.record(id)).root);
      return null;
    },

    'journal.list': () => this.journal.list(),
    'journal.report': () => this.report(),
    'journal.clear': async () => {
      await this.journal.clear();
      return null;
    },
  };
}

function toSummary(details: ProjectDetails): ProjectSummary {
  const { id, name, root, group, branch, failure, changes, lastSend: last, exposed } = details;
  const { private: privateSide, public: publicSide, busy } = details;
  return {
    id,
    name,
    root,
    group,
    branch,
    failure,
    changes,
    private: privateSide,
    public: publicSide,
    lastSend: last,
    exposed,
    busy,
  };
}

const repositoryView = ({ name, owner, url, visibility, empty }: Repository): RepositoryView => ({
  name,
  owner,
  url,
  visibility,
  empty,
});

/** "exactOptionalPropertyTypes" for what zod calls partial. */
const definedOnly = <T extends object>(value: T): { [K in keyof T]: NonNullable<T[K]> } =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as {
    [K in keyof T]: NonNullable<T[K]>;
  };

const isBad = (status: string): boolean => ['failed', 'blocked', 'behind'].includes(status);

const without = <T>(values: Record<string, T>, id: string): Record<string, T> =>
  Object.fromEntries(Object.entries(values).filter(([key]) => key !== id));

/** A name every system accepts. The user can still change it in the dialog. */
const fileName = (text: string): string => text.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'theme';

/** The only addresses the interface can open. */
function linkOf(link: Input<'app.link'>): string {
  switch (link.to) {
    case 'git':
      return 'https://git-scm.com/downloads';
    case 'github-token':
      return `${GITHUB_URL}/settings/tokens/new?scopes=repo,workflow&description=DoublePush`;
    case 'forgejo-token': {
      const url = URL.canParse(link.url) ? new URL(link.url) : undefined;
      if (!url || !/^https?:$/.test(url.protocol) || url.username !== '' || url.password !== '')
        throw new DoublePushError('invalid-input', 'Invalid address.');
      return `${url.origin}${url.pathname.replace(/\/+$/, '')}/user/settings/applications`;
    }
  }
}
