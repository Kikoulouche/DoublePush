import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { analyzeProject, type Analysis } from '../../src/core/projects/analyze';
import { listContent } from '../../src/core/projects/copy';
import type { SetupChoices, SetupContext } from '../../src/core/projects/setup';
import { DenyList } from '../../src/core/security/denylist';
import { hookRunner, okGit, temporaryDirectory } from './sandbox';
import { FAKE } from './secrets';

/** A folder DoublePush does not know yet, with two servers. */
export interface Folder {
  directory: string;
  project: string;
  publicServer: string;
  privateServer: string;
  context: SetupContext;
  choices: SetupChoices;
  write(file: string, content: string): Promise<void>;
  git(...args: string[]): Promise<string>;
  commit(message: string, ...files: string[]): Promise<void>;
  analyze(publicRemote?: string | null): Promise<Analysis>;
  /** Every file of the folder and of its .git, with its content. */
  snapshot(): Promise<Record<string, string>>;
}

export async function createFolder(): Promise<Folder> {
  const directory = await temporaryDirectory();
  const project = path.join(directory, 'my shop');
  const publicServer = path.join(directory, 'public.git');
  const privateServer = path.join(directory, 'private.git');
  await mkdir(project);
  await okGit(directory, 'init', '-q', '--bare', publicServer);
  await okGit(directory, 'init', '-q', '--bare', privateServer);
  const context = {
    dataDirectory: path.join(directory, 'data'),
    deny: new DenyList(),
    runner: hookRunner,
  };
  const git = (...args: string[]): Promise<string> => okGit(project, ...args);
  const folder: Folder = {
    directory,
    project,
    publicServer,
    privateServer,
    context,
    choices: { name: 'Shop', privateUrl: privateServer, allowInsecure: true, language: 'en' },
    write: async (file, content) => {
      const full = path.join(project, file);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content);
    },
    git,
    commit: async (message, ...files) => {
      await git('add', '-f', '--', ...files);
      await git('commit', '-q', '-m', message);
    },
    analyze: (publicRemote) =>
      analyzeProject({
        folder: project,
        dataDirectory: context.dataDirectory,
        deny: context.deny,
        ...(publicRemote === undefined ? {} : { publicRemote }),
      }),
    snapshot: async () => Object.fromEntries(await listContent(project)),
  };
  await folder.write('.env', `API_SECRET=${FAKE.envValue}\n`);
  await folder.write('src/app.js', 'console.log("hello");\n');
  return folder;
}

/** Case A: a clean history, partly online. */
export async function createClean(): Promise<Folder> {
  const folder = await createFolder();
  await folder.write('.gitignore', '.env\n');
  await folder.git('init', '-q', '-b', 'main');
  await folder.git('remote', 'add', 'github', folder.publicServer);
  await folder.commit('First', '.gitignore', 'src/app.js');
  await folder.git('push', '-q', '-u', 'github', 'main');
  await folder.write('src/app.js', 'console.log("second");\n');
  await folder.commit('Second', 'src/app.js');
  return folder;
}

/**
 * Case B: the public server has a clean start, then private files were committed locally and
 * sent to the private server. The push address of the public remote was blocked by hand.
 */
export async function createMixed(): Promise<Folder> {
  const folder = await createClean();
  await folder.commit('Private settings', '.env');
  await folder.write('src/app.js', 'console.log("third");\n');
  await folder.commit('Third', 'src/app.js');
  await folder.git('remote', 'add', 'forge', folder.privateServer);
  await folder.git('push', '-q', '-u', 'forge', 'main');
  await folder.git('config', 'remote.github.pushurl', 'no_push');
  await folder.git('branch', 'experiment');
  await folder.write('notes.txt', 'not committed\n');
  return folder;
}
