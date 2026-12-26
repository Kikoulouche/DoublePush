import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { withCredentials, type Credentials } from '../credentials/server';
import type { GitAuth } from '../credentials/auth';
import { DoublePushError, type ErrorCode } from '../errors';
import { REMOTE, type Identities, type Skipped } from '../git/completeRepo';
import { isOid, ZERO_OID, type RunGit } from '../git/objects';
import { compare, listServer, overNetwork, type Relation } from '../git/remote';
import { redactUrls } from '../redact';
import { findTraps, type Trap } from '../projects/portability';
import type { Project } from '../projects/project';
import { assertCompleteDestination } from '../security/destination';
import type { Finding } from '../security/findings';
import type { HookRunner } from '../security/hookScript';
import type { VisibilityCheck } from '../security/visibility';
import { isMissing, readJson, writeJson } from '../storage/files';
import { withLock } from '../storage/lock';
import { resumeReceive } from './apply';
import { NO_REDIRECTION, publicPushUrl, pushComplete, pushPublic } from './push';
import { recordComplete, recordPublic } from './record';

/** How to reach the two servers. Built from the accounts, which this module knows nothing of. */
export interface Servers {
  helper: HookRunner;
  visibility: VisibilityCheck;
  /** Asked for when needed: a token missing on one side must not stop the other. */
  privateCredentials?: CredentialSource | undefined;
  publicCredentials?: CredentialSource | undefined;
}

type CredentialSource = Credentials | (() => Promise<Credentials>);

export type Side = 'private' | 'public';

export type SideStatus =
  | 'sent'
  | 'up-to-date'
  | 'nothing-to-send'
  /** A barrier objected. Nothing left, and nothing was committed. */
  | 'blocked'
  /** The server has commits this machine lacks: they must be received first. */
  | 'behind'
  | 'failed'
  /** Not asked for, or the project has no such side. */
  | 'skipped';

export interface SideResult {
  status: SideStatus;
  error?: { code: ErrorCode | 'unknown'; message: string } | undefined;
  /** What blocks, on the public side. */
  findings?: Finding[] | undefined;
}

export interface SendResult {
  private: SideResult;
  public: SideResult;
  /** Files the private side does not save. */
  skipped: Skipped[];
  excluded: string[];
}

export type SendStep = 'contacting' | 'committing' | 'sending-private' | 'sending-public';

export interface SendOptions {
  message: string;
  sides?: readonly Side[];
  identities?: Identities | undefined;
  signal?: AbortSignal | undefined;
  onStep?: (step: SendStep) => void;
}

export const failure = (error: unknown): SideResult => {
  if (error instanceof DoublePushError)
    return {
      status: error.code === 'not-fast-forward' ? 'behind' : 'failed',
      error: { code: error.code, message: redactUrls(error.message) },
    };
  const message = error instanceof Error ? redactUrls(error.message) : 'Unknown error';
  return { status: 'failed', error: { code: 'unknown', message } };
};

// --- What the servers have --------------------------------------------------------------------

export type SideState =
  { relation: Relation; tip: string | undefined } | { error: NonNullable<SideResult['error']> };

/** Fetches the branch, unless this machine already has its last commit. Local files stay as is. */
async function receive(options: {
  git: RunGit;
  prefix: readonly string[];
  cwd: string;
  url: string;
  remote: string;
  branch: string;
  local: string | undefined;
  auth: GitAuth;
  signal: AbortSignal | undefined;
}): Promise<SideState> {
  const { git, prefix, cwd, url, remote, branch, local, auth, signal } = options;
  const name = `refs/heads/${branch}`;
  const tip = (await listServer(url, { cwd, auth, signal })).find(([, ref]) => ref === name)?.[0];
  if (tip !== undefined && !ZERO_OID.test(tip)) {
    const args = ['cat-file', '-e', `${tip}^{commit}`];
    if ((await git(args, { okCodes: [1, 128] })).code !== 0)
      await overNetwork(
        git,
        [
          ...prefix,
          'fetch',
          '--quiet',
          '--no-tags',
          '--no-recurse-submodules',
          '--no-write-fetch-head',
          '--',
          remote,
          `+${name}:refs/remotes/${remote}/${branch}`,
        ],
        { auth, signal },
      );
  }
  const known = tip === undefined || ZERO_OID.test(tip) ? undefined : tip;
  return { relation: await compare(git, local, known), tip: known };
}

const stateOf = async (work: Promise<SideState>): Promise<SideState> => {
  try {
    return await work;
  } catch (error) {
    if (error instanceof DoublePushError && error.code === 'aborted') throw error;
    return { error: failure(error).error ?? { code: 'unknown', message: '' } };
  }
};

async function privateState(
  project: Project,
  auth: GitAuth,
  signal: AbortSignal | undefined,
): Promise<SideState> {
  const { complete, record, store } = project;
  await assertCompleteDestination(complete);
  return receive({
    git: complete.git,
    prefix: NO_REDIRECTION,
    cwd: store.directory,
    url: record.privateUrl,
    remote: REMOTE,
    branch: await complete.branch(),
    local: await complete.head(),
    auth,
    signal,
  });
}

async function publicState(
  project: Project,
  remote: string,
  auth: GitAuth,
  signal: AbortSignal | undefined,
): Promise<SideState> {
  const { repo } = project;
  return receive({
    git: repo.git,
    prefix: [],
    cwd: repo.root,
    url: await publicPushUrl(repo, remote),
    remote,
    branch: await repo.branch(),
    local: await repo.head(),
    auth,
    signal,
  });
}

type WithAccess = <T>(side: Side, operation: (auth: GitAuth) => Promise<T>) => Promise<T>;

export const accessTo =
  (servers: Servers): WithAccess =>
  async (side, operation) => {
    const source = side === 'private' ? servers.privateCredentials : servers.publicCredentials;
    const credentials = typeof source === 'function' ? await source() : source;
    return withCredentials(credentials, servers.helper, operation);
  };

/** Asks both servers at the same time whether they are ahead. */
export async function contact(
  project: Project,
  servers: Servers,
  sides: readonly Side[],
  signal: AbortSignal | undefined,
): Promise<Partial<Record<Side, SideState>>> {
  const access = accessTo(servers);
  const remote = project.record.publicRemote;
  const [privateSide, publicSide] = await Promise.all([
    sides.includes('private')
      ? stateOf(access('private', (auth) => privateState(project, auth, signal)))
      : undefined,
    sides.includes('public') && remote !== null
      ? stateOf(access('public', (auth) => publicState(project, remote, auth, signal)))
      : undefined,
  ]);
  return {
    ...(privateSide ? { private: privateSide } : {}),
    ...(publicSide ? { public: publicSide } : {}),
  };
}

/** For the list of projects, and before a send. */
export const checkServers = (
  project: Project,
  servers: Servers,
  signal?: AbortSignal,
): Promise<Partial<Record<Side, SideState>>> =>
  withLock(project.store.lock, () => contact(project, servers, ['private', 'public'], signal));

// --- What was published ------------------------------------------------------------------------

const publishedSchema = z.strictObject({ version: z.literal(1), oid: z.string().refine(isOid) });

/** The last commit that this machine and the public server had in common. */
export const lastPublished = async (project: Project): Promise<string | undefined> =>
  (await readJson(project.store.published, publishedSchema))?.oid;

export const rememberPublished = (project: Pick<Project, 'store'>, oid: string): Promise<void> =>
  writeJson(project.store.published, { version: 1, oid });

// --- Last result ------------------------------------------------------------------------------

/** Findings are not kept: they are computed again, and describe private files. */
const lastSendSchema = z.strictObject({
  version: z.literal(1),
  at: z.string(),
  failed: z.array(z.enum(['private', 'public'])),
});

const lastSendFile = (project: Project): string =>
  path.join(project.store.directory, 'last-send.json');

export async function lastSend(
  project: Project,
): Promise<{ at: string; failed: Side[] } | undefined> {
  const stored = await readJson(lastSendFile(project), lastSendSchema);
  return stored && { at: stored.at, failed: stored.failed };
}

/** The sides whose last send failed, even after a restart. */
export const failedSides = async (project: Project): Promise<Side[]> =>
  (await lastSend(project))?.failed ?? [];

const remember = (project: Project, failed: readonly Side[]): Promise<void> =>
  writeJson(lastSendFile(project), { version: 1, at: new Date().toISOString(), failed });

// --- Sending ----------------------------------------------------------------------------------

/** What an interrupted operation of ours may have left in .git. */
async function cleanIndexBackups(project: Project): Promise<void> {
  const index = await project.repo.gitPath('index');
  for (const name of await readdir(path.dirname(index)))
    if (name.startsWith('index.doublepush-'))
      await rm(path.join(path.dirname(index), name), { force: true });
}

async function pushSides(
  project: Project,
  servers: Servers,
  sides: readonly Side[],
  states: Partial<Record<Side, SideState>>,
  result: SendResult,
  options: { signal?: AbortSignal | undefined; onStep?: ((step: SendStep) => void) | undefined },
): Promise<void> {
  const access = accessTo(servers);
  const { signal, onStep } = options;
  // What could not even be committed needs a whole new send, not another push.
  const uncommitted = result.private.status === 'failed';

  const attempt = async (side: Side, send: () => Promise<SideResult>): Promise<void> => {
    // Already decided: blocked, or not asked for.
    if (!sides.includes(side) || result[side].status !== 'skipped') return;
    const state = states[side];
    if (!state) return;
    if ('error' in state) result[side] = { status: 'failed', error: state.error };
    else if (state.relation === 'behind' || state.relation === 'diverged')
      result[side] = { status: 'behind' };
    else {
      onStep?.(side === 'private' ? 'sending-private' : 'sending-public');
      try {
        result[side] = await send();
      } catch (error) {
        result[side] = failure(error);
      }
    }
  };

  // The private side first: it is the backup.
  await attempt('private', () =>
    access('private', async (auth) => ({
      status: await pushComplete({
        complete: project.complete,
        visibility: servers.visibility,
        auth,
        signal,
      }),
    })),
  );
  await attempt('public', () =>
    access('public', async (auth) => {
      const { status, check } = await pushPublic({
        repo: project.repo,
        guard: await project.guard(signal),
        remote: project.record.publicRemote ?? '',
        privateSide: project.privateSide,
        auth,
        signal,
      });
      if (status === 'blocked') return { status, findings: check?.blocking };
      const head = await project.repo.head();
      if (head !== undefined && status !== 'nothing-to-send')
        await rememberPublished(project, head);
      return { status };
    }),
  );
  await remember(
    project,
    (['private', 'public'] as const).filter(
      (side) => result[side].status === 'failed' && !(side === 'private' && uncommitted),
    ),
  );
}

const nothing = (): SendResult => ({
  private: { status: 'skipped' },
  public: { status: 'skipped' },
  skipped: [],
  excluded: [],
});

/**
 * "Send everything": commits on each side, then sends to each server. The two sides never depend
 * on each other, and any doubt about the public one leaves the private one going.
 */
export async function sendAll(
  project: Project,
  servers: Servers,
  options: SendOptions,
): Promise<SendResult> {
  const { message, identities, signal, onStep } = options;
  const { record, repo, complete, store } = project;
  if (message.trim() === '') throw new DoublePushError('invalid-input', 'Empty message.');
  const sides = (options.sides ?? ['private', 'public']).filter(
    (side) => side === 'private' || record.publicRemote !== null,
  );

  return withLock(store.lock, async () => {
    await resumeReceive(project);
    await repo.assertReady();
    await cleanIndexBackups(project);
    onStep?.('contacting');
    const states = await contact(project, servers, sides, signal);
    if (signal?.aborted) throw new DoublePushError('aborted', 'The operation was cancelled.');

    onStep?.('committing');
    const result = nothing();
    if (sides.includes('public')) {
      const state = states.public;
      // Committing on top of an old state would only create a conflict.
      const late = state && 'relation' in state && ['behind', 'diverged'].includes(state.relation);
      if (record.hold !== null)
        result.public = {
          status: 'blocked',
          error: { code: 'blocked', message: 'The online history holds secrets.' },
        };
      else if (!late)
        try {
          const guard = await project.guard(signal);
          const { status, check } = await recordPublic({
            repo,
            guard,
            message,
            identity: identities?.public,
          });
          if (status === 'blocked') result.public = { status: 'blocked', findings: check.blocking };
        } catch (error) {
          // The check itself failed: same consequence as a refusal.
          const { error: reason } = failure(error);
          if (reason?.code === 'aborted') throw error;
          result.public = { status: 'blocked', error: reason };
        }
    }
    if (sides.includes('private'))
      try {
        const { exclusions } = record;
        const saved = await recordComplete({
          complete,
          source: repo,
          exclusions,
          message,
          identity: identities?.private,
        });
        result.skipped = saved.skipped;
        result.excluded = saved.excluded;
      } catch (error) {
        result.private = failure(error);
      }

    await pushSides(project, servers, sides, states, result, { signal, onStep });
    return result;
  });
}

/** Sends again what failed, and only that. Commits nothing. */
export async function retrySend(
  project: Project,
  servers: Servers,
  options: { signal?: AbortSignal | undefined; onStep?: (step: SendStep) => void } = {},
): Promise<SendResult> {
  return withLock(project.store.lock, async () => {
    const sides = await failedSides(project);
    const result = nothing();
    if (sides.length === 0) return result;
    options.onStep?.('contacting');
    const states = await contact(project, servers, sides, options.signal);
    await pushSides(project, servers, sides, states, result, options);
    return result;
  });
}

// --- Preview ----------------------------------------------------------------------------------

export interface PreviewFile {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
  /** Goes to the private side only. */
  private: boolean;
  size: number;
}

export interface Preview {
  private: PreviewFile[];
  /** null: the project has no public side. */
  public: PreviewFile[] | null;
  findings: Finding[];
  /** The check could not run: the public side will be blocked. */
  checkError: SideResult['error'];
  skipped: Skipped[];
  /** What another system may not accept. */
  traps: Trap[];
}

const sizeOf = async (file: string): Promise<number> => {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if (isMissing(error)) return 0;
    throw error;
  }
};

/** What a send would record on each side. Changes nothing, in either repository. */
export async function previewSend(project: Project, message = ''): Promise<Preview> {
  const { repo, complete, record } = project;
  const withSize = async (file: Omit<PreviewFile, 'size'>): Promise<PreviewFile> => ({
    ...file,
    size: file.kind === 'deleted' ? 0 : await sizeOf(path.join(repo.root, file.path)),
  });

  const publicChanges = await repo.changes();
  const publicPaths = new Set([
    ...(await repo.trackedPaths()),
    ...publicChanges.map((change) => change.path),
  ]);
  const { changes, skipped } = await complete.pending(repo, record.exclusions);
  const preview: Preview = {
    private: await Promise.all(
      changes.map((change) => withSize({ ...change, private: !publicPaths.has(change.path) })),
    ),
    public: null,
    findings: [],
    checkError: undefined,
    skipped,
    traps: await findTraps(
      repo.root,
      changes.filter(({ kind }) => kind !== 'deleted').map((change) => change.path),
      await complete.trackedPaths(),
    ),
  };
  if (record.publicRemote === null) return preview;

  preview.public = await Promise.all(
    publicChanges.map((change) =>
      withSize({
        path: change.path,
        kind: change.kind === 'untracked' ? 'added' : change.kind,
        private: false,
      }),
    ),
  );
  try {
    preview.findings = (await (await project.guard()).checkBeforeCommit(message)).blocking;
  } catch (error) {
    preview.checkError = failure(error).error;
  }
  return preview;
}
