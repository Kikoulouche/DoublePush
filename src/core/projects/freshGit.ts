import { cp, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { withCredentials } from '../credentials/server';
import { DoublePushError } from '../errors';
import { LOAD_ANY_NAME } from '../git/merge';
import type { RunGit } from '../git/objects';
import { PublicRepo } from '../git/publicRepo';
import { listServer, overNetwork } from '../git/remote';
import { runGit, splitNul } from '../git/run';
import type { PublicAccess } from './setup';
import { readIfPresent, writeAtomic } from '../storage/files';
import { writeExcludes } from '../security/protect';
import type { DenyList } from '../security/denylist';

export const NO_HELPER = { command: '', args: [] };

/** Personal settings that follow from the former .git to the new one. */
const CARRIED =
  /^(user\..*|commit\.gpgsign|tag\.gpgsign|gpg\..*|core\.(autocrlf|eol|safecrlf|filemode|ignorecase|symlinks|precomposeunicode|longpaths|hookspath))$/i;

async function carryPersonalSettings(from: string, repo: PublicRepo): Promise<void> {
  const list = await runGit(
    ['config', '--file', path.join(from, 'config'), '--no-includes', '--list', '-z'],
    { cwd: repo.root },
  );
  for (const entry of splitNul(list.stdout)) {
    const at = entry.indexOf('\n');
    const name = at === -1 ? entry : entry.slice(0, at);
    if (CARRIED.test(name))
      await repo.git(['config', '--local', name, at === -1 ? 'true' : entry.slice(at + 1)]);
  }
  const hooks = path.join(from, 'hooks');
  const target = await repo.gitPath('hooks');
  await mkdir(target, { recursive: true });
  for (const name of await readdir(hooks).catch((): string[] => []))
    if (!name.endsWith('.sample'))
      await cp(path.join(hooks, name), path.join(target, name), { recursive: true });
  const exclude = await readIfPresent(path.join(from, 'info', 'exclude'));
  if (exclude !== undefined) await writeAtomic(await repo.gitPath('info/exclude'), exclude, 0o644);
}

/**
 * Prepares a new .git in `workspace`, from the public server only: nothing of the former .git
 * is copied but personal settings. Its index already matches the project folder.
 */
export async function prepareFreshGit(options: {
  root: string;
  workspace: string;
  formerGit: string | undefined;
  url: string | undefined;
  branch: string;
  deny: DenyList;
  access?: PublicAccess | undefined;
  signal?: AbortSignal | undefined;
}): Promise<PublicRepo> {
  const { root, workspace, formerGit, url, branch, deny, access, signal } = options;
  await mkdir(path.dirname(workspace), { recursive: true });
  const cwd = path.dirname(workspace);

  /** Clones the public repository. Returns false when it is empty. */
  const clone = async (from: string): Promise<boolean> => {
    const credentials = access && { ...access, url: from };
    return withCredentials(credentials, access?.helper ?? NO_HELPER, async (auth) => {
      // Any failure stops here, while nothing has been changed yet.
      const heads = (await listServer(from, { cwd, auth, signal }))
        .map(([, name]) => name)
        .filter((name) => name.startsWith('refs/heads/'));
      if (heads.length === 0) return false;
      if (!heads.includes(`refs/heads/${branch}`))
        throw new DoublePushError(
          'public-branch-missing',
          `The public repository has no branch named ${branch}.`,
        );
      const args = ['clone', '--quiet', '--no-checkout', '--template=', '--origin', 'origin'];
      const git: RunGit = (more, rest = {}) => runGit(more, { ...rest, cwd });
      await overNetwork(git, [...args, `--branch=${branch}`, '--', from, workspace], {
        auth,
        signal,
      });
      return true;
    });
  };

  const cloned = url !== undefined && (await clone(url));
  if (!cloned)
    await runGit(['init', '--quiet', '--template=', `--initial-branch=${branch}`, workspace], {
      cwd,
    });
  const repo = await PublicRepo.open(workspace);
  await mkdir(path.join(workspace, '.git', 'info'), { recursive: true });
  if (!cloned && url !== undefined) await repo.git(['remote', 'add', '--', 'origin', url]);
  if (formerGit !== undefined) await carryPersonalSettings(formerGit, repo);
  await writeExcludes(repo, deny);

  if ((await repo.head()) !== undefined)
    await runGit(
      [
        `--git-dir=${path.join(workspace, '.git')}`,
        `--work-tree=${root}`,
        ...LOAD_ANY_NAME,
        'reset',
        '--mixed',
        '--quiet',
      ],
      { cwd: root, signal },
    );
  return repo;
}
