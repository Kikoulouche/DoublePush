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
} from '../../src/app/shared/contract';
import { createFolder, type Folder } from './folder';
import { startForge, type Forge } from './forge';
import { hookRunner } from './sandbox';
import { credentialHelper } from './world';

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
  const desktop: Desktop = {
    chooseFolder: () => Promise.resolve(folder.project),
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
