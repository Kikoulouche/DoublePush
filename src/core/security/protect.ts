import { LANGUAGE_CODES, type Language } from '../../i18n/languages';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { PublicRepo } from '../git/publicRepo';
import type { ProjectStore } from '../storage/projectStore';
import {
  isInside,
  privateDirectory,
  readIfPresent,
  removeTemporaries,
  renameWhenFree,
  writeAtomic,
  writeJson,
} from '../storage/files';
import type { DenyList } from './denylist';
import { HOOK_MARK, publicHook, relayHook, shellQuote, type HookRunner } from './hookScript';

export const hookContextSchema = z.strictObject({
  version: z.literal(1),
  root: z.string().min(1),
  language: z.enum(LANGUAGE_CODES),
  forbidden: z.array(z.string()),
  allowances: z.string().min(1),
  /** Why nothing may be published for now, whatever is pushed. */
  hold: z.enum(['history-exposed']).nullable(),
  complete: z.strictObject({ gitDir: z.string().min(1), url: z.string().min(1) }).nullable(),
});

export type HookContext = z.infer<typeof hookContextSchema>;

const BEGIN = '# >>> DoublePush: never publish these files';
const END = '# <<< DoublePush';
const PREVIOUS = 'pre-push.before-doublepush';

const RELAYED = [
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'post-rewrite',
  'pre-auto-gc',
  'sendemail-validate',
];
/** Called very often, or changing Git's behaviour by existing: relayed only when in use. */
const RELAYED_IF_PRESENT = [
  'reference-transaction',
  'post-index-change',
  'pre-receive',
  'update',
  'post-receive',
  'post-update',
  'push-to-checkout',
  'proc-receive',
];

function withoutBlock(text: string): string {
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END, start);
  if (start === -1 || end === -1) return text;
  return text.slice(0, start) + text.slice(end + END.length).replace(/^\r?\n/, '');
}

/** Barrier 2, seen by every Git client. Lines written by the user are kept. */
export async function writeExcludes(repo: PublicRepo, deny: DenyList): Promise<void> {
  const file = await repo.gitPath('info/exclude');
  const current = (await readIfPresent(file)) ?? '';
  const own = withoutBlock(current);
  // Last, because the last matching rule wins.
  const separator = own === '' || own.endsWith('\n') ? '' : '\n';
  const next = `${own}${separator}${[BEGIN, ...deny.toGitExclude(), END].join('\n')}\n`;
  if (next === current) return;
  await mkdir(path.dirname(file), { recursive: true });
  await writeAtomic(file, next, 0o644);
}

/** Takes the protections away when a project leaves DoublePush. Everything else stays. */
export async function unprotect(repo: PublicRepo): Promise<void> {
  const exclude = await repo.gitPath('info/exclude');
  const text = await readIfPresent(exclude);
  if (text !== undefined && withoutBlock(text) !== text)
    await writeAtomic(exclude, withoutBlock(text), 0o644);

  const common = await repo.commonDirectory();
  await removeTemporaries(path.dirname(exclude));
  await removeTemporaries(path.join(common, 'hooks'));
  const get = async (name: string): Promise<string | undefined> => {
    const args = ['config', '--local', '--get', name];
    const { code, stdout } = await repo.git(args, { okCodes: [1] });
    return code === 0 ? stdout.toString('utf8').replace(/\r?\n$/, '') : undefined;
  };
  const own = path.join(common, 'doublepush');
  const current = await get('core.hooksPath');
  if (current !== undefined && isInside(own, path.resolve(repo.root, current))) {
    const previous = await get('doublepush.previousHooksPath');
    if (previous !== undefined && (await get('doublepush.previousHooksWereLocal')) === 'true')
      await repo.git(['config', '--local', 'core.hooksPath', previous]);
    else await repo.git(['config', '--local', '--unset-all', 'core.hooksPath']);
  }
  await repo.git(['config', '--local', '--remove-section', 'doublepush'], { okCodes: [1, 128] });
  await rm(own, { recursive: true, force: true });

  const hook = path.join(common, 'hooks', 'pre-push');
  if ((await readIfPresent(hook))?.includes(HOOK_MARK)) {
    await rm(hook);
    const previous = path.join(common, 'hooks', PREVIOUS);
    if ((await readIfPresent(previous)) !== undefined) await renameWhenFree(previous, hook);
  }
}

async function writeHook(file: string, content: string): Promise<boolean> {
  const executable =
    process.platform === 'win32' ||
    (((await stat(file).catch(() => undefined))?.mode ?? 0) & 0o100) !== 0;
  if (executable && (await readIfPresent(file)) === content) return false;
  await writeAtomic(file, content, 0o755);
  return true;
}

/** Usual case: .git/hooks. An existing hook is renamed, then called after the check. */
async function installInDefaultFolder(
  common: string,
  runner: HookRunner,
  contextFile: string,
): Promise<boolean> {
  const hooks = path.join(common, 'hooks');
  await mkdir(hooks, { recursive: true });
  const file = path.join(hooks, 'pre-push');
  const existing = await readIfPresent(file);
  if (existing !== undefined && !existing.includes(HOOK_MARK)) {
    const previous = path.join(hooks, PREVIOUS);
    // Another tool replaced our hook: its new version wins, the older one is kept aside.
    if ((await readIfPresent(previous)) !== undefined)
      await renameWhenFree(previous, `${previous}.${Date.now()}`);
    await renameWhenFree(file, previous);
  }
  // Relative to the hook, so that the project can be moved.
  return writeHook(file, publicHook(runner, contextFile, `"$(dirname "$0")/${PREVIOUS}"`));
}

/** core.hooksPath is in use (Husky, for instance): its folder is relayed, never modified. */
async function installInOwnFolder(
  repo: PublicRepo,
  own: string,
  previous: string,
  runner: HookRunner,
  contextFile: string,
): Promise<boolean> {
  await mkdir(own, { recursive: true });
  const present = new Set(
    await readdir(path.resolve(repo.root, previous)).catch((): string[] => []),
  );
  const target = (name: string): string => shellQuote(`${previous}/${name}`);
  let changed = await writeHook(
    path.join(own, 'pre-push'),
    publicHook(runner, contextFile, target('pre-push')),
  );
  for (const name of [...RELAYED, ...RELAYED_IF_PRESENT.filter((item) => present.has(item))])
    changed = (await writeHook(path.join(own, name), relayHook(target(name)))) || changed;
  return changed;
}

/** Barrier 5. Returns true when something had to be installed or repaired. */
export async function ensureHook(
  repo: PublicRepo,
  runner: HookRunner,
  contextFile: string,
): Promise<boolean> {
  const common = await repo.commonDirectory();
  const own = path.join(common, 'doublepush', 'hooks');
  const get = ['config', '--type=path', '--get'];
  const read = async (args: readonly string[]): Promise<string | undefined> => {
    const { code, stdout } = await repo.git(args, { okCodes: [1] });
    return code === 0 ? stdout.toString('utf8').replace(/\r?\n$/, '') : undefined;
  };

  const effective = await read([...get, 'core.hooksPath']);
  if (effective === undefined || effective === '')
    return installInDefaultFolder(common, runner, contextFile);

  const isOwn = path.relative(path.resolve(repo.root, effective), own) === '';
  let previous = isOwn ? await read([...get, 'doublepush.previousHooksPath']) : effective;
  previous ??= path.join(common, 'hooks');
  if (!isOwn) {
    // Remembered so that removing the project can put everything back.
    const wasLocal = (await read(['config', '--local', '--get', 'core.hooksPath'])) !== undefined;
    await repo.git(['config', '--local', 'doublepush.previousHooksPath', previous]);
    await repo.git(['config', '--local', 'doublepush.previousHooksWereLocal', String(wasLocal)]);
  }
  const changed = await installInOwnFolder(repo, own, previous, runner, contextFile);
  if (!isOwn) await repo.git(['config', '--local', 'core.hooksPath', own]);
  return changed || !isOwn;
}

/** Puts the lasting protections in place, or back in place. Run before every operation. */
export async function protect(options: {
  repo: PublicRepo;
  store: ProjectStore;
  deny: DenyList;
  runner: HookRunner;
  language: Language;
  complete: { gitDir: string; url: string } | null;
  hold?: 'history-exposed' | null;
}): Promise<{ hookRepaired: boolean }> {
  const { repo, store, deny, runner, language, complete } = options;
  await privateDirectory(store.directory);
  const context: HookContext = {
    version: 1,
    root: repo.root,
    language,
    forbidden: [...deny.patterns],
    allowances: store.allowances,
    hold: options.hold ?? null,
    complete,
  };
  await writeJson(store.hookContext, context);
  await writeExcludes(repo, deny);
  return { hookRepaired: await ensureHook(repo, runner, store.hookContext) };
}
