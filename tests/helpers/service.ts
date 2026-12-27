import path from 'node:path';
import { MemorySecretStore, type SecretStore } from '../../src/core/credentials/secretStore';
import { Service, type Desktop } from '../../src/app/main/service';
import type {
  Choices,
  Failure,
  Input,
  Method,
  Outputs,
  ProjectDetails,
  StepEvent,
  UpdateView,
} from '../../src/app/shared/contract';
import type { Installation } from '../../src/platform/installation';
import { localSource, type UpdateSource } from '../../src/services/updates';
import { createFolder, type Folder } from './folder';
import { startForge, type Forge } from './forge';
import { hookRunner } from './sandbox';
import { credentialHelper } from './world';

export interface DesktopWorld {
  focused: boolean;
  notified: [string, string][];
  started: { file: string; args: readonly string[]; cwd: string }[];
  /** The file the user would choose. */
  document: string | undefined;
  saved: { name: string; content: string }[];
  program: string | undefined;
  /** Files the user would attach to a version. */
  files: string[];
  startFolders: (string | undefined)[];
  restarts: number;
}

/** The whole application but its window, with two hosting services. */
export interface TestService {
  folder: Folder;
  home: Forge;
  site: Forge;
  service: Service;
  secrets: SecretStore;
  steps: StepEvent[];
  opened: string[];
  desktop: Desktop;
  /** What the desktop was asked, and what it will answer. */
  world: DesktopWorld;
  /** Used at the next start. */
  installation: Installation;
  updates: UpdateSource;
  updateViews: UpdateView[];
  call: <M extends Method>(method: M, input?: Input<M>) => Promise<Outputs[M]>;
  fails: <M extends Method>(method: M, input?: Input<M>) => Promise<Failure>;
  accounts: { home: string; site: string };
  choices: (change?: Partial<Choices>) => Choices;
  /** Adds the project, and opens it. */
  add: (change?: Partial<Choices>) => Promise<ProjectDetails>;
  /** The application closed and started again. */
  restart: () => void;
}

export async function createService(
  create: () => Promise<Folder> = createFolder,
): Promise<TestService> {
  const folder = await create();
  const home = await startForge(folder.directory, 'forgejo');
  const site = await startForge(folder.directory, 'forgejo-public');
  await home.create('shop', true);
  await site.create('shop-public', false);
  const secrets = new MemorySecretStore();
  const steps: StepEvent[] = [];
  const opened: string[] = [];
  const world: DesktopWorld = {
    focused: true,
    notified: [],
    started: [],
    document: undefined,
    saved: [],
    program: undefined,
    files: [],
    startFolders: [],
    restarts: 0,
  };
  const desktop: Desktop = {
    chooseFolder: (first) => {
      world.startFolders.push(first);
      return Promise.resolve(folder.project);
    },
    chooseFiles: () => Promise.resolve(world.files),
    chooseProgram: () => Promise.resolve(world.program),
    start: ({ file, args }, cwd) => {
      world.started.push({ file, args, cwd });
      return Promise.resolve();
    },
    openDocument: () => Promise.resolve(world.document),
    saveDocument: (name, content) => {
      world.saved.push({ name, content });
      return Promise.resolve(true);
    },
    isFocused: () => world.focused,
    restart: () => {
      world.restarts += 1;
    },
    notify: (title, text) => {
      world.notified.push([title, text]);
      return true;
    },
    chooseCertificate: () => Promise.resolve(undefined),
    openFolder: (target) => {
      opened.push(target);
      return Promise.resolve();
    },
    openText: (target) => {
      opened.push(target);
      return Promise.resolve();
    },
    openLink: (target) => {
      opened.push(target);
      return Promise.resolve();
    },
  };
  const updateViews: UpdateView[] = [];
  const about: Pick<TestService, 'installation' | 'updates'> = {
    installation: { kind: 'source', executable: process.execPath },
    updates: localSource('http://127.0.0.1:9'),
  };
  const start = (): Service =>
    new Service({
      dataDirectory: folder.context.dataDirectory,
      configDirectory: path.join(folder.directory, 'config'),
      secrets,
      tokens: 'session',
      runner: hookRunner,
      credentialHelper,
      version: '0.0.0',
      systemLanguage: 'en',
      desktop,
      onStep: (event) => steps.push(event),
      ...about,
      onUpdate: (view) => updateViews.push(view),
    });

  const test: TestService = {
    folder,
    home,
    site,
    service: start(),
    secrets,
    steps,
    opened,
    desktop,
    world,
    updateViews,
    get installation() {
      return about.installation;
    },
    set installation(value) {
      about.installation = value;
    },
    get updates() {
      return about.updates;
    },
    set updates(value) {
      about.updates = value;
    },
    call: async <M extends Method>(method: M, input?: Input<M>) => {
      const answer = await test.service.call(method, input);
      if ('failure' in answer) throw new Error(`${method}: ${JSON.stringify(answer.failure)}`);
      return answer.ok as Outputs[M];
    },
    fails: async (method, input) => {
      const answer = await test.service.call(method, input);
      if ('ok' in answer) throw new Error(`${method} succeeded.`);
      return answer.failure;
    },
    accounts: { home: '', site: '' },
    choices: (change) => ({
      name: 'Shop',
      private: { url: home.repositoryUrl(), account: test.accounts.home, confirmed: false },
      public: { kind: 'address', url: site.repositoryUrl(), account: test.accounts.site },
      allowInsecure: false,
      confirmDiverged: false,
      gitignore: '.env\n',
      exclusions: ['node_modules/'],
      ...change,
    }),
    add: async (change) => {
      await test.call('setup.choose');
      await test.call('setup.plan', test.choices(change));
      const { id } = await test.call('setup.add', test.choices(change));
      return test.call('project.open', { id });
    },
    restart: () => {
      test.service = start();
    },
  };
  for (const side of ['home', 'site'] as const) {
    const { url, token } = test[side];
    const account = { kind: 'forgejo', url, token, allowInsecure: true, authority: null } as const;
    test.accounts[side] = (await test.call('accounts.add', account)).account.id;
  }
  return test;
}
