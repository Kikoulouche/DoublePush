import { spawn } from 'node:child_process';
import { access, constants, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { DoublePushError } from '../../core/errors';
import { compareVersions, parseVersion } from '../../core/release/semver';
import { privateDirectory, readJson, renameWhenFree, writeJson } from '../../core/storage/files';
import type { Installation } from '../../platform/installation';
import { removeUnfinished, replaceAppImage, sha256 } from '../../platform/replaceFile';
import {
  downloadUpdate,
  findUpdate,
  updateFileName,
  updateSchema,
  type Update,
  type UpdateSource,
} from '../../services/updates';
import type { Failure, UpdateView } from '../shared/contract';
import type { Settings } from '../shared/schema';
import type { SettingsFile } from './settings';

/** A version that was downloaded and checked, and waits for the application to close. */
const readySchema = z.strictObject({
  update: updateSchema,
  /** Its installation has started. Still here at the next start, it did not succeed. */
  tried: z.boolean(),
});
type Ready = z.infer<typeof readySchema>;

export interface UpdaterOptions {
  version: string;
  installation: Installation;
  source: UpdateSource;
  /** Where downloads wait. Only this class writes there. */
  directory: string;
  settings: SettingsFile;
  failure: (error: unknown) => Failure;
  /** A version the user has not heard of yet. */
  onFound: (version: string, isReady: boolean) => Promise<void>;
  onChange: (view: UpdateView) => void;
  /** Replaced in the tests. */
  run?: (file: string, args: string[]) => Promise<void>;
}

/** Starts a program that goes on once DoublePush is closed. */
const startDetached = (file: string, args: string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: 'ignore' });
    child.on('error', reject);
    child.on('spawn', () => {
      child.unref();
      resolve();
    });
  });

/**
 * New versions of DoublePush. This copy is only replaced when it belongs to the user: what a
 * package manager installed is updated by it, and the user is told how.
 */
export class Updater {
  private readonly options: UpdaterOptions;
  private readonly started: Promise<void>;
  private found: Update | null = null;
  private ready: Ready | null = null;
  private canReplace = false;
  private checking: Promise<void> | undefined;
  private control: AbortController | undefined;
  private progress: number | null = null;
  private checkedAt: number | null = null;
  private failed: Failure | null = null;
  private told = '';
  private ignored: string | null = null;

  constructor(options: UpdaterOptions) {
    this.options = options;
    this.started = this.start().catch(() => undefined);
  }

  private get file(): string {
    return path.join(this.options.directory, 'version');
  }

  private get record(): string {
    return path.join(this.options.directory, 'version.json');
  }

  private async start(): Promise<void> {
    const { installation, settings, version } = this.options;
    const { kind, executable } = installation;
    const isSupported = process.arch === 'x64' && (kind === 'nsis' || kind === 'appimage');
    this.canReplace =
      isSupported &&
      (kind === 'nsis' ||
        (await access(path.dirname(executable), constants.W_OK).then(
          () => true,
          () => false,
        )));
    this.ignored = (await settings.read()).updates.ignored;
    if (kind === 'appimage') await removeUnfinished(executable);
    const ready = await readJson(this.record, readySchema).catch(() => undefined);
    const isNewer = ready && compareText(ready.update.version, version) > 0;
    if (!isNewer || ready.tried || !this.canReplace) {
      await this.forget();
      if (isNewer && ready.tried) {
        this.found = ready.update;
        this.fail(new DoublePushError('update-failed', `Version ${ready.update.version}`));
      }
      return;
    }
    this.ready = ready;
    this.found = ready.update;
  }

  private async forget(): Promise<void> {
    this.ready = null;
    await rm(this.options.directory, { recursive: true, force: true });
  }

  private fail(error: unknown): void {
    this.failed = this.options.failure(error);
  }

  private changed(): void {
    this.options.onChange(this.now());
  }

  private now(): UpdateView {
    const { found } = this;
    const { kind } = this.options.installation;
    return {
      kind,
      checking: this.checking !== undefined,
      checkedAt: this.checkedAt,
      failure: this.failed,
      found: found && {
        version: found.version,
        notes: found.notes,
        size: found.file?.size ?? null,
        // Without a file that can be checked, it is up to the user.
        byHand: !this.canReplace || !found.file,
        ignored: this.ignored === found.version,
        state: this.ready ? 'ready' : this.progress === null ? 'found' : 'downloading',
        progress: this.progress ?? 0,
      },
    };
  }

  async view(): Promise<UpdateView> {
    await this.started;
    // Changed with the other settings, by a profile for instance.
    this.ignored = (await this.options.settings.read()).updates.ignored;
    return this.now();
  }

  /** Looks for a new version, unless the user does not want to. `asked`: with a button. */
  async check(asked: boolean): Promise<UpdateView> {
    await this.started;
    const { updates } = await this.options.settings.read();
    const isWanted =
      asked || (updates.mode !== 'never' && this.options.installation.kind !== 'source');
    if (!isWanted || this.control) return this.now();
    this.checking ??= this.look().finally(() => {
      this.checking = undefined;
    });
    this.changed();
    await this.checking;
    this.changed();
    const { found } = this;
    if (!found || asked || found.version === updates.ignored) return this.now();
    if (updates.mode === 'automatic' && this.canReplace && found.file && !this.ready)
      await this.download().catch(() => undefined);
    if (this.told !== found.version) {
      this.told = found.version;
      await this.options.onFound(found.version, this.ready !== null);
    }
    return this.now();
  }

  private async look(): Promise<void> {
    const { source, version, installation, settings } = this.options;
    const { kind } = installation;
    const { channel } = (await settings.read()).updates;
    try {
      const found = await findUpdate(source, {
        current: version,
        // Whoever uses a beta gets the next ones, up to the final version.
        beta: channel === 'beta' || (parseVersion(version)?.prerelease ?? '') !== '',
        ...(kind === 'nsis' || kind === 'appimage'
          ? { fileName: (name: string) => updateFileName(kind, name) }
          : {}),
      });
      this.checkedAt = Date.now();
      this.failed = null;
      // What waits is only replaced by something newer.
      const waiting = this.ready?.update.version;
      if (waiting !== undefined && (!found || compareText(found.version, waiting) <= 0)) return;
      if (this.ready) await this.forget();
      this.found = found;
    } catch (error) {
      this.fail(error);
    }
  }

  async download(): Promise<UpdateView> {
    await this.started;
    const { found } = this;
    if (this.ready) return this.now();
    if (!found?.file || !this.canReplace)
      throw new DoublePushError('invalid-input', 'There is nothing to download.');
    if (this.control) throw new DoublePushError('locked', 'A download is in progress.');
    const control = new AbortController();
    this.control = control;
    this.progress = 0;
    this.failed = null;
    this.changed();
    try {
      const { source, directory } = this.options;
      await this.forget();
      await privateDirectory(directory);
      let shown = 0;
      await downloadUpdate(source, found.file, this.file, {
        signal: control.signal,
        onProgress: (part) => {
          this.progress = part;
          if (part - shown < 0.01) return;
          shown = part;
          this.changed();
        },
      });
      const ready = { update: found, tried: false };
      await writeJson(this.record, ready);
      this.ready = ready;
    } catch (error) {
      await this.forget();
      if (!control.signal.aborted) {
        this.fail(error);
        throw error;
      }
    } finally {
      this.control = undefined;
      this.progress = null;
      this.changed();
    }
    return this.now();
  }

  /** Stops a download, and forgets what was downloaded. */
  async cancel(): Promise<UpdateView> {
    await this.started;
    if (this.control) this.control.abort();
    else await this.forget();
    this.changed();
    return this.now();
  }

  /** Says nothing more about this version. */
  async ignore(isIgnored: boolean): Promise<Settings> {
    await this.started;
    const version = isIgnored ? (this.found?.version ?? null) : null;
    const next = await this.options.settings.change((settings) => ({
      ...settings,
      updates: { ...settings.updates, ignored: version },
    }));
    this.ignored = version;
    if (isIgnored) await this.cancel();
    this.changed();
    return next;
  }

  get isReady(): boolean {
    return this.ready !== null;
  }

  /**
   * While DoublePush closes. Never throws: the version that is here keeps working. The file is
   * checked again, since it may have waited for long. true: the new version will start by itself.
   */
  async install(restart: boolean): Promise<boolean> {
    const { ready } = this;
    const digest = ready?.update.file?.sha256;
    if (!ready || digest === undefined) return false;
    const { installation, run = startDetached } = this.options;
    try {
      await writeJson(this.record, { ...ready, tried: true });
      if (installation.kind === 'appimage') {
        await replaceAppImage(installation.executable, this.file, digest);
        await this.forget();
        return false;
      }
      if ((await sha256(this.file)) !== digest) return false;
      const installer = `${this.file}.exe`;
      await renameWhenFree(this.file, installer);
      await run(installer, ['--updated', '/S', ...(restart ? ['--force-run'] : [])]);
      return restart;
    } catch {
      return false;
    }
  }
}

function compareText(a: string, b: string): number {
  const [left, right] = [parseVersion(a), parseVersion(b)];
  return left && right ? compareVersions(left, right) : 0;
}
