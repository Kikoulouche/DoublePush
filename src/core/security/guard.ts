import { lstat, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { DoublePushError } from '../errors';
import {
  introducedBy,
  isOid,
  isSubmodule,
  listIndex,
  listTree,
  readObjects,
  type TreeEntry,
} from '../git/objects';
import type { PublicRepo } from '../git/publicRepo';
import { lookInside } from '../release/archive';
import { splitNul } from '../git/run';
import { isMissing } from '../storage/files';
import type { Allowances } from './allowances';
import type { DenyList } from './denylist';
import { collectEnvValues } from './envValues';
import type { CheckResult, Finding, Place } from './findings';
import { SecretScanner } from './scanner';

/** GitHub refuses files above 100 MB anyway. What is too large to be read is blocked. */
export const MAXIMUM_SCANNED_SIZE = 100 * 1024 * 1024;

/** A reference about to be pushed. */
export interface OutgoingRef {
  /** A commit, or an annotated tag. */
  oid: string;
  /** The name it will have on the server, such as refs/heads/main. */
  name: string;
}

/** Line endings depend on the machine; the content does not. */
const normalize = (content: Buffer): Buffer =>
  Buffer.from(content.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');

/**
 * Barriers 1 to 4. Used by the preview, the commit, the push and the pre-push hook, so that all
 * of them give the same answer. Any failure throws: the caller must then block the public side.
 */
export class PublicGuard {
  private readonly repo: PublicRepo;
  private readonly deny: DenyList;
  private readonly allowances: Allowances;
  private readonly scanner: SecretScanner;
  private readonly signal: AbortSignal | undefined;
  /** Folders where a .env could not be looked for. */
  readonly unreadable: readonly string[];

  private constructor(
    repo: PublicRepo,
    deny: DenyList,
    allowances: Allowances,
    scanner: SecretScanner,
    unreadable: readonly string[],
    signal?: AbortSignal,
  ) {
    this.repo = repo;
    this.deny = deny;
    this.allowances = allowances;
    this.scanner = scanner;
    this.unreadable = unreadable;
    this.signal = signal;
  }

  /** Reads the .env files again each time: their values may have changed. */
  static async create(options: {
    repo: PublicRepo;
    deny: DenyList;
    allowances: Allowances;
    /** The folder whose .env files matter, when the repository is still being prepared. */
    envRoot?: string;
    signal?: AbortSignal | undefined;
  }): Promise<PublicGuard> {
    const env = await collectEnvValues(options.envRoot ?? options.repo.root);
    return new PublicGuard(
      options.repo,
      options.deny,
      options.allowances,
      new SecretScanner(env.values),
      env.unreadable,
      options.signal,
    );
  }

  /** What "git add" and "git commit" would record, checked before anything enters .git. */
  async checkBeforeCommit(message: string): Promise<CheckResult> {
    const findings = this.inText(message, (line) => ({ kind: 'commit-message', line }));
    const changes = await this.repo.changes();
    const changed = new Set(changes.map((change) => change.path));

    const index = await listIndex(this.repo.git);
    const kept = index.filter((entry) => !changed.has(entry.path));
    findings.push(...(await this.inForbiddenEntries(kept, await this.repo.trackedButIgnored())));

    const pending = changes.filter((change) => change.kind !== 'deleted').map(({ path }) => path);
    const ignored = new Set(await this.repo.ignoredAmong(pending));
    for (const file of pending) {
      if (this.signal?.aborted)
        throw new DoublePushError('aborted', 'The operation was cancelled.');
      const content = await this.readWorkingFile(file);
      if (content === undefined) continue;
      if (typeof content === 'string') {
        findings.push(this.tooLarge(file, content));
        continue;
      }
      findings.push(...this.inName(file, normalize(content), ignored.has(file)));
      findings.push(...this.inContent(file, content));
    }
    return this.allowances.sort(findings);
  }

  /** What the index holds once everything is staged: the exact content of the next commit. */
  async checkStaged(): Promise<CheckResult> {
    const args = ['diff', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '-z'];
    const changed = new Set(splitNul((await this.repo.git(args)).stdout));
    const index = await listIndex(this.repo.git);
    const findings = await this.inForbiddenEntries(index, await this.repo.trackedButIgnored());
    findings.push(...(await this.inBlobs(index.filter((entry) => changed.has(entry.path)))));
    return this.allowances.sort(findings);
  }

  /**
   * Everything a push would send: each commit, not only the last one.
   * `known` are commits the server was seen to have. A local "origin/main" is not proof enough:
   * it may date from a time when that remote was another server.
   */
  async checkOutgoing(
    refs: readonly OutgoingRef[],
    known: readonly string[],
  ): Promise<CheckResult> {
    const findings: Finding[] = [];
    const commits: string[] = [];

    for (const ref of refs) {
      const short = ref.name.replace(/^refs\/(heads|tags)\//, '');
      findings.push(...this.inText(short, () => ({ kind: 'ref', name: this.scanner.mask(short) })));
      commits.push(await this.peel(ref.oid, findings));
    }

    const outgoing = await this.newCommits(commits, known);
    const introductions = await introducedBy(this.repo.git, outgoing);
    findings.push(...(await this.inForbiddenEntries(introductions, [])));
    findings.push(...(await this.inBlobs(introductions)));
    await this.read(outgoing, (oid, content) => {
      const start = content.indexOf('\n\n');
      const message = start === -1 ? '' : content.toString('utf8', start + 2);
      findings.push(
        ...this.inText(message, (line) => ({ kind: 'commit-message', line, commit: oid })),
      );
    });

    // The final state too: it may still hold a file that was already online.
    for (const commit of new Set(commits)) {
      const tree = await listTree(this.repo.git, commit);
      const ignored = await this.repo.ignoredAmong(tree.map((entry) => entry.path));
      findings.push(...(await this.inForbiddenEntries(tree, ignored, commit)));
    }
    return this.allowances.sort(findings);
  }

  /** Release notes are published as they are. */
  checkReleaseNotes(notes: string): CheckResult {
    return this.allowances.sort(this.inText(notes, (line) => ({ kind: 'release-notes', line })));
  }

  /**
   * A file about to be attached to a version. It is in no commit, and may be an archive: what it
   * holds is looked at as well. `opaque`: part of it could not be, so only the user can vouch.
   */
  checkAttachment(name: string, content: Buffer): CheckResult & { opaque: boolean } {
    if (content.length > MAXIMUM_SCANNED_SIZE)
      return { ...this.allowances.sort([this.tooLarge(name, name)]), opaque: true };
    const findings: Finding[] = [];
    const inspect = (file: string, data: Buffer): void => {
      findings.push(...this.inName(file, normalize(data), false), ...this.inContent(file, data));
    };
    inspect(name, content);
    const readable = lookInside(name, content, (entry) => {
      inspect(entry.name, entry.content);
    });
    return { ...this.allowances.sort(findings), opaque: !readable };
  }

  // --- Barriers 2 and 3: names -------------------------------------------------------------

  private async inForbiddenEntries(
    entries: readonly (TreeEntry & { commit?: string })[],
    ignored: readonly string[],
    commit?: string,
  ): Promise<Finding[]> {
    const ignoredPaths = new Set(ignored);
    const suspects = entries.filter(
      (entry) => this.deny.match(entry.path) !== undefined || ignoredPaths.has(entry.path),
    );
    const contents = new Map<string, Buffer>();
    await this.read(
      suspects.filter((entry) => !isSubmodule(entry)).map((entry) => entry.oid),
      (oid, content) => contents.set(oid, normalize(content)),
      () => undefined,
    );
    return suspects.flatMap((entry) =>
      this.inName(
        entry.path,
        contents.get(entry.oid) ?? Buffer.from(entry.oid),
        ignoredPaths.has(entry.path),
        entry.commit ?? commit,
      ),
    );
  }

  private inName(file: string, content: Buffer, ignored: boolean, commit?: string): Finding[] {
    const real: Place = { kind: 'file', path: file };
    const shown: Place = {
      kind: 'file',
      path: this.scanner.mask(file),
      ...(commit === undefined ? {} : { commit }),
    };
    const findings: Finding[] = [];
    const rule = this.deny.match(file);
    if (rule !== undefined)
      findings.push({
        barrier: 'forbidden-file',
        rule,
        place: shown,
        fingerprint: this.allowances.fingerprint(rule, real, content),
      });
    else if (ignored)
      findings.push({
        barrier: 'tracked-but-ignored',
        rule: '.gitignore',
        place: shown,
        fingerprint: this.allowances.fingerprint('.gitignore', real, content),
      });
    return findings;
  }

  // --- Barrier 4: contents -----------------------------------------------------------------

  private inContent(file: string, content: Buffer, commit?: string): Finding[] {
    const from = commit === undefined ? {} : { commit };
    const shown = this.scanner.mask(file);
    const inside = this.scanner.scan(content).map((hit) => ({
      hit,
      real: { kind: 'file', path: file } as const,
      place: { kind: 'file', path: shown, line: hit.line, ...from } as const,
    }));
    const inName = this.scanner.scanText(file).map((hit) => ({
      hit,
      real: { kind: 'path', path: file } as const,
      place: { kind: 'path', path: shown, ...from } as const,
    }));
    return [...inside, ...inName].map(({ hit, real, place }) => ({
      barrier: 'secret-content',
      rule: hit.rule,
      place,
      ...(hit.source === undefined ? {} : { source: hit.source }),
      fingerprint: this.allowances.fingerprint(hit.rule, real, hit.secret),
    }));
  }

  private inText(text: string, place: (line: number) => Place): Finding[] {
    return this.scanner.scanText(text).map((hit) => ({
      barrier: 'secret-content',
      rule: hit.rule,
      place: place(hit.line),
      ...(hit.source === undefined ? {} : { source: hit.source }),
      fingerprint: this.allowances.fingerprint(hit.rule, place(hit.line), hit.secret),
    }));
  }

  private async inBlobs(entries: readonly (TreeEntry & { commit?: string })[]): Promise<Finding[]> {
    // The same content may sit at several paths, and each path is judged on its own.
    const places = new Map<string, Map<string, string | undefined>>();
    for (const entry of entries) {
      if (isSubmodule(entry)) continue;
      const paths = places.get(entry.oid) ?? new Map<string, string | undefined>();
      if (!paths.has(entry.path)) paths.set(entry.path, entry.commit);
      places.set(entry.oid, paths);
    }
    const findings: Finding[] = [];
    await this.read(
      places.keys(),
      (oid, content) => {
        for (const [file, commit] of places.get(oid) ?? [])
          findings.push(...this.inContent(file, content, commit));
      },
      (oid) => {
        for (const [file, commit] of places.get(oid) ?? [])
          findings.push(this.tooLarge(file, oid, commit));
      },
    );
    return findings;
  }

  private tooLarge(file: string, content: string, commit?: string): Finding {
    return {
      barrier: 'secret-content',
      rule: 'too-large',
      place: { kind: 'file', path: this.scanner.mask(file), ...(commit ? { commit } : {}) },
      fingerprint: this.allowances.fingerprint('too-large', { kind: 'file', path: file }, content),
    };
  }

  // --- Reading -----------------------------------------------------------------------------

  private async read(
    oids: Iterable<string>,
    onContent: (oid: string, content: Buffer) => void,
    onTooLarge: (oid: string) => void = (oid) => {
      throw new DoublePushError('check-failed', `Object ${oid} is too large to be checked.`);
    },
  ): Promise<void> {
    await readObjects(
      this.repo.git,
      { prefix: this.repo.prefix, cwd: this.repo.root, signal: this.signal },
      oids,
      MAXIMUM_SCANNED_SIZE,
      ({ oid, content }) => {
        if (content) onContent(oid, content);
        else onTooLarge(oid);
      },
    );
  }

  /**
   * Reads a file the way Git would record it: a link is its target's name.
   * A file too large to be read gives a text that identifies its current state.
   */
  private async readWorkingFile(file: string): Promise<Buffer | string | undefined> {
    const full = path.join(this.repo.root, file);
    try {
      const info = await lstat(full);
      if (info.isSymbolicLink()) return Buffer.from(await readlink(full));
      if (info.isDirectory()) return undefined; // a submodule: only its commit is recorded
      if (!info.isFile())
        throw new DoublePushError('check-failed', 'A special file cannot be checked.');
      if (info.size > MAXIMUM_SCANNED_SIZE) return `${info.size}:${info.mtimeMs}`;
      return await readFile(full);
    } catch (error) {
      if (isMissing(error)) return undefined; // checked again once staged
      throw error;
    }
  }

  /** Follows annotated tags down to their commit, and checks their messages. */
  private async peel(oid: string, findings: Finding[]): Promise<string> {
    let current = oid;
    for (let depth = 0; depth < 10; depth += 1) {
      const type = (await this.repo.git(['cat-file', '-t', current])).stdout.toString().trim();
      if (type === 'commit') return current;
      if (type !== 'tag') break;
      const text = (await this.repo.git(['cat-file', 'tag', current])).stdout.toString('utf8');
      const target = /^object ([0-9a-f]+)$/m.exec(text)?.[1] ?? '';
      const name = /^tag (.+)$/m.exec(text)?.[1] ?? '';
      const message = text.slice(text.indexOf('\n\n') + 2);
      const shown = this.scanner.mask(name);
      findings.push(
        ...this.inText(`${message}\n${name}`, (line) => ({ kind: 'tag', name: shown, line })),
      );
      if (!isOid(target)) break;
      current = target;
    }
    throw new DoublePushError('check-failed', 'Only commits and tags can be published.');
  }

  private async newCommits(
    commits: readonly string[],
    known: readonly string[],
  ): Promise<string[]> {
    if (commits.length === 0) return [];
    const present = await this.repo.presentCommits(known);
    const input = [...commits, ...present.map((oid) => `^${oid}`)].join('\n') + '\n';
    const { stdout } = await this.repo.git(['rev-list', '--stdin'], { input });
    return stdout
      .toString('utf8')
      .split('\n')
      .filter((line) => line !== '');
  }
}
