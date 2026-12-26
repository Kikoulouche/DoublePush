import { lstat, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SecretStore } from '../../core/credentials/secretStore';
import { DoublePushError } from '../../core/errors';
import { DEFAULT_EXCLUSIONS, REMOTE, type Identity } from '../../core/git/completeRepo';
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
import { projectStore } from '../../core/storage/projectStore';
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
import { Accounts, GITHUB_URL } from '../../services/accounts';
import { isRepositoryName, repositoryOf, type Repository } from '../../services/provider';
import {
  inputs,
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
  type PublicChoice,
  type ReceiveOutcome,
  type RepositoryView,
  type SendOutcome,
  type SideView,
  type StartInfo,
  type StepEvent,
} from '../shared/contract';
import { translate, type TextKey } from '../../i18n';
import { Journal } from './journal';
import { SettingsFile } from './settings';

/** What only the desktop can do. Replaced in the tests. */
export interface Desktop {
  chooseFolder(): Promise<string | undefined>;
  /** Content of a small text file chosen by the user. */
  chooseCertificate(): Promise<string | undefined>;
  openFolder(folder: string): Promise<void>;
  /** Opens a text file, in the program the user has for that. */
  openText(file: string): Promise<void>;
  openLink(url: string): Promise<void>;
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
  systemLanguage: 'fr' | 'en';
  desktop: Desktop;
  onStep(event: StepEvent): void;
  accounts?: (secrets: SecretStore) => Accounts;
}

type Handlers = { [M in Method]: (input: Input<M>) => Promise<Outputs[M]> };

interface Draft {
  analysis: Analysis;
  folder: string;
  /** Set when a public side is being added to this project. */
  projectId?: string;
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

const MAXIMUM_EDITED = 4 * 1024 * 1024;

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
  private readonly undecided = new Map<string, Undecided>();
  private setupControl: AbortController | undefined;
  private readonly sends = new Map<string, AbortController>();
  private readonly queues = new Map<string, Promise<unknown>>();
  /** What the servers answered last, and what was shown last. */
  private readonly answers = new Map<string, Remembered>();
  private readonly shown = new Map<string, ProjectDetails>();
  private readonly findings = new Map<string, Map<string, Finding>>();
  private readonly exposed = new Map<string, Finding[]>();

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
    // Before anything else: folders left half changed by a crash come back as they were.
    this.restored = this.recoverAll();
  }

  private async recoverAll(): Promise<string[]> {
    const { context } = this;
    const restored = await recoverSetups(context.dataDirectory);
    await resumeRecoveries(context);
    return restored;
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
    const project = await openProject(id, this.context);
    if (!(await exists(project.store.receive))) return project;
    // The application stopped while files were being replaced: this comes before anything else.
    await this.journaled('receive', record.name, () => finishInterrupted(project));
    return openProject(id, this.context);
  }

  private async text(key: TextKey): Promise<string> {
    return translate(await this.language(), key);
  }

  private async language(): Promise<'fr' | 'en'> {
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
    const { groups } = await this.settings.read();
    const preview: Preview = await previewSend(project);
    const last = await lastSend(project);
    const failed = last?.failed ?? [];
    const answer = this.answers.get(record.id) ?? {};

    const branch = await repo.branch();
    const privateTip = await sentTip(complete.git, REMOTE, await complete.branch());
    const privateHead = await complete.head();
    const privateUnsent = await unsentCommits(complete.git, privateHead, privateTip);
    let publicSide: SideView | null = null;
    let publicUrl: string | null = null;
    if (record.publicRemote !== null) {
      publicUrl = redactUrls(await publicPushUrl(repo, record.publicRemote));
      const tip = await sentTip(repo.git, record.publicRemote, branch);
      const unsent = await unsentCommits(repo.git, await repo.head(), tip);
      publicSide = this.sideView({
        failed: failed.includes('public'),
        toSend: (preview.public?.length ?? 0) > 0 || unsent.size > 0,
        blocked:
          record.hold !== null || preview.findings.length > 0 || preview.checkError !== undefined,
        answer: answer.public,
      });
    }
    const changed = [...preview.private, ...(preview.public ?? [])].map((file) => file.path);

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
      replacedGit: record.undo.replacedGit,
      exposedFindings: record.hold === null ? [] : await this.exposedIn(project),
      accepted: [...(await Allowances.load(store.allowances)).list()],
    };
    this.shown.set(record.id, details);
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

  private async unavailable(record: ProjectRecord, error: unknown): Promise<ProjectSummary> {
    const unknown: SideView = { state: 'offline', failure: null };
    return {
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

  /** The name and e-mail of the commits, or an explanation rather than an obscure refusal. */
  private async identity(project: Project): Promise<Identity | undefined> {
    const { identity } = await this.settings.read();
    if (identity) return identity;
    const name = await project.repo.config('user.name');
    const email = await project.repo.config('user.email');
    if (!name || !email)
      throw new DoublePushError('identity-missing', 'No name or e-mail for the commits.');
    return undefined;
  }

  private async send(
    id: string,
    action: 'send' | 'retry',
    operation: (project: Project, control: AbortController) => Promise<SendResult>,
  ): Promise<SendOutcome> {
    if (this.sends.has(id)) throw new DoublePushError('locked', 'A send is already in progress.');
    const control = new AbortController();
    this.sends.set(id, control);
    const { name } = await this.record(id);
    try {
      return await this.exclusive(id, () =>
        this.journaled(
          action,
          name,
          async (commands) => {
            const project = await this.open(id);
            const result = await operation(project, control);
            this.answers.set(id, this.answersFrom(result));
            return {
              private: this.outcome(result.private),
              public: this.outcome(result.public),
              findings: await this.view(project, result.public.findings ?? []),
              skipped: result.skipped,
              excluded: result.excluded,
              commands: commands.map((command) => this.clean(command)),
            } satisfies SendOutcome;
          },
          (result) => {
            const sides = [result.private, result.public];
            const bad = sides.filter(({ status }) =>
              ['failed', 'blocked', 'behind'].includes(status),
            );
            const asked = sides.filter(({ status }) => status !== 'skipped');
            const cancelled = sides.some(({ failure }) => failure?.code === 'aborted');
            return {
              outcome: cancelled
                ? 'cancelled'
                : bad.length === 0
                  ? 'ok'
                  : bad.length < asked.length
                    ? 'partial'
                    : 'failed',
              private: result.private.status,
              public: result.public.status,
              failure: bad.find(({ failure }) => failure)?.failure ?? null,
            };
          },
        ),
      );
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
        identity: await this.identity(project),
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
      return await this.exclusive(id, () =>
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
  };

  // --- Adding a project ---------------------------------------------------------------------

  private analysisView(analysis: Analysis): AnalysisView {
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
      defaultExclusions: [...DEFAULT_EXCLUSIONS],
    };
  }

  /** Looks at a folder the user chose. The page never names a folder itself. */
  private async analyze(
    base: Omit<Draft, 'analysis'>,
    options: { publicRemote?: string | null; allowances?: Allowances } = {},
  ): Promise<AnalysisView> {
    this.setupControl?.abort();
    const control = new AbortController();
    this.setupControl = control;
    try {
      const { dataDirectory, deny } = this.context;
      const { signal } = control;
      const { folder } = base;
      const analysis = await analyzeProject({ folder, dataDirectory, deny, signal, ...options });
      if (signal.aborted) throw new DoublePushError('aborted', 'The operation was cancelled.');
      this.draft = { ...base, analysis };
      return this.analysisView(analysis);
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
    const control = new AbortController();
    this.setupControl = control;
    return {
      context: { ...this.context, signal: control.signal, publicAccess },
      end: () => {
        this.setupControl = undefined;
      },
    };
  }

  // --- Accounts -----------------------------------------------------------------------------

  private async accountViews(): Promise<AccountView[]> {
    const records = await listProjects(this.options.dataDirectory);
    return Promise.all(
      (await this.accounts.list()).map(async ({ id, kind, url, login, allowInsecure }) => ({
        id,
        kind,
        url,
        login,
        allowInsecure,
        hasToken: await this.accounts.hasToken(id),
        projects: records
          .filter(({ accounts }) => accounts.private === id || accounts.public === id)
          .map(({ name }) => name),
      })),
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

  private readonly handlers: Handlers = {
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
      const folder = await this.options.desktop.chooseFolder();
      return folder === undefined ? null : this.analyze({ folder });
    },
    'setup.analyze': ({ publicRemote }) => {
      const { analysis, ...base } = this.currentDraft();
      return this.analyze(base, { publicRemote, allowances: analysis.allowances });
    },
    'setup.accept': async ({ fingerprint }) => {
      const { analysis, ...base } = this.currentDraft();
      const finding = [...analysis.privateFindings, ...analysis.exposedFindings].find(
        (item) => item.fingerprint === fingerprint,
      );
      if (!finding) throw new DoublePushError('project-changed', 'This content changed.');
      await analysis.allowances.accept(finding);
      const publicRemote = analysis.publicRemote?.name ?? null;
      return this.analyze(base, { publicRemote, allowances: analysis.allowances });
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
      const folder = await this.options.desktop.chooseFolder();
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
    'project.send': ({ id, message }) =>
      this.send(id, 'send', async (project, { signal }) =>
        sendAll(project, await this.servers(project), {
          message,
          signal,
          identity: await this.identity(project),
          onStep: (step) => {
            this.options.onStep({ id, step });
          },
        }),
      ),
    'project.retry': ({ id }) =>
      this.send(id, 'retry', async (project, { signal }) =>
        retrySend(project, await this.servers(project), {
          signal,
          onStep: (step) => {
            this.options.onStep({ id, step });
          },
        }),
      ),
    'project.receive': ({ id, decisions }) => this.receive(id, decisions),
    'project.leaveConflicts': ({ id }) =>
      this.exclusive(id, async () => {
        this.undecided.delete(id);
        await removeFolder(projectStore(this.options.dataDirectory, id).conflicts);
        return null;
      }),
    'project.conflictTexts': ({ id, conflict }) =>
      this.exclusive(id, async () =>
        readVersions(await this.open(id), this.conflictOf(id, conflict)),
      ),
    'project.conflictKey': ({ id, conflict, key }) =>
      this.exclusive(id, async () =>
        readEnvValues(await this.open(id), this.conflictOf(id, conflict), key),
      ),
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
        await this.options.desktop.openText(file);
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
    'project.update': ({ id, name, group, exclusions }) =>
      this.exclusive(id, async () => {
        await this.journaled('update-project', name, () =>
          updateProject(this.options.dataDirectory, id, { name: name.trim(), exclusions }),
        );
        await this.settings.change((settings) => ({
          ...settings,
          groups: withGroup(settings.groups, id, group.trim()),
        }));
        return this.details(await this.open(id));
      }),
    'project.keysChanged': ({ id }) =>
      this.exclusive(id, async () => {
        const { name } = await this.record(id);
        await this.journaled('keys-changed', name, () => acknowledgeExposure(id, this.context));
        this.exposed.delete(id);
        return this.details(await this.open(id));
      }),
    'project.analyze': async ({ id }) => {
      const { root } = await this.record(id);
      const store = projectStore(this.options.dataDirectory, id);
      const allowances = await Allowances.load(store.allowances);
      return this.analyze({ folder: root, projectId: id }, { allowances });
    },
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
        groups: withGroup(settings.groups, id, ''),
      }));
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

function withGroup(groups: Record<string, string>, id: string, group: string): typeof groups {
  const others = Object.entries(groups).filter(([key]) => key !== id);
  return Object.fromEntries(group === '' ? others : [...others, [id, group]]);
}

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
