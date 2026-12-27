import type { SecretStore } from '../../../core/credentials/secretStore';
import type { Identities } from '../../../core/git/completeRepo';
import type { Project } from '../../../core/projects/project';
import type { ProjectRecord } from '../../../core/projects/record';
import type { Finding } from '../../../core/security/findings';
import type { Servers, SideResult } from '../../../core/sync/send';
import type { Language, TextKey } from '../../../i18n';
import type { Accounts } from '../../../services/accounts';
import type {
  Failure,
  FindingView,
  Input,
  JournalEntry,
  Method,
  Outputs,
  SideOutcome,
} from '../../shared/contract';
import type { Desktop } from '../service';
import type { SettingsFile } from '../settings';
import type { Updater } from '../updater';

export type Handlers = { [M in Method]: (input: Input<M>) => Promise<Outputs[M]> };

/** What a function of the application may use of the service. Each one lives in its own file. */
export interface Host {
  readonly settings: SettingsFile;
  readonly secrets: SecretStore;
  readonly accounts: Accounts;
  readonly desktop: Desktop;
  readonly updater: Updater;
  /** Leaving now would interrupt something. */
  isBusy(): boolean;
  record(id: string): Promise<ProjectRecord>;
  open(id: string): Promise<Project>;
  /** One operation at a time on a project. */
  exclusive<T>(id: string, operation: () => Promise<T>): Promise<T>;
  /** The same, for what lasts: the user can cancel it, and is warned before leaving. */
  lasting<T>(id: string, operation: (signal: AbortSignal) => Promise<T>): Promise<T>;
  journaled<T>(
    action: JournalEntry['action'],
    project: string | null,
    operation: () => Promise<T>,
    describe?: (result: T) => Partial<JournalEntry>,
  ): Promise<T>;
  servers(project: Project): Promise<Servers>;
  identities(project: Project): Promise<Identities>;
  view(project: Project, findings: readonly Finding[]): Promise<FindingView[]>;
  outcome(side: SideResult): SideOutcome;
  failure(error: unknown): Failure;
  text(key: TextKey): Promise<string>;
  language(): Promise<Language>;
}
