import { mkdir, readdir, readFile, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Method } from '../../src/app/shared/contract';
import { okGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';
import { createService } from '../helpers/service';

const files = async (folder: string): Promise<string[]> =>
  (await okGit(folder, 'ls-tree', '-r', '--name-only', 'main')).trim().split('\n');

describe('the application', () => {
  it('adds a project, sends it, and shows it', async () => {
    const test = await createService();
    const project = await test.add();
    const { id } = project;
    expect(project).toMatchObject({
      name: 'Shop',
      private: { state: 'to-send' },
      public: { state: 'to-send' },
      lastSend: null,
      canRetry: false,
    });
    const secret = project.preview.private.find((file) => file.path === '.env');
    expect(secret?.private).toBe(true);
    expect(project.preview.public?.map((file) => file.path)).not.toContain('.env');

    const outcome = await test.call('project.send', { id, message: 'First version' });
    expect(outcome).toMatchObject({ private: { status: 'sent' }, public: { status: 'sent' } });
    expect(await files(test.home.folder())).toContain('.env');
    expect(await files(test.site.folder())).toEqual(['.gitignore', 'src/app.js']);
    expect(test.steps.map(({ step }) => step)).toEqual([
      'contacting',
      'committing',
      'sending-private',
      'sending-public',
    ]);

    const [summary] = await test.call('projects.list');
    expect(summary).toMatchObject({
      changes: 0,
      private: { state: 'up-to-date' },
      public: { state: 'up-to-date' },
    });
    expect(summary?.lastSend).not.toBeNull();
    const [version] = await test.call('project.history', { id });
    expect(version).toMatchObject({
      subject: 'First version',
      private: { sent: true },
      public: { sent: true },
    });
    const kept = await test.call('project.privateFiles', { id });
    expect(kept.find((file) => file.path === '.env')?.saved).toBe(true);
    const names = (await test.call('accounts.list')).map((account) => account.projects);
    expect(names).toEqual([['Shop'], ['Shop']]);
  });

  it('shows neither a token nor a personal folder', async () => {
    const test = await createService();
    const { id } = await test.add();
    const outcome = await test.call('project.send', { id, message: 'x' });
    expect(outcome.commands.length).toBeGreaterThan(0);
    test.site.down = true;
    await test.folder.write('new.txt', 'x');
    await test.call('project.send', { id, message: 'y' });
    const journal = await test.call('journal.list');
    const report = await test.call('journal.report');
    const shown = JSON.stringify([outcome, journal, await test.call('project.open', { id })]);
    const everything = `${shown}${report}`;
    for (const secret of [test.home.token, test.site.token, FAKE.envValue])
      expect(everything).not.toContain(secret);
    expect(journal.map((entry) => [entry.action, entry.outcome])).toEqual([
      ['send', 'partial'],
      ['send', 'ok'],
      ['add-project', 'ok'],
      ['add-account', 'ok'],
      ['add-account', 'ok'],
    ]);
    // The report is meant to be posted in public.
    for (const private_ of ['Shop', 'shop', '127.0.0.1', test.folder.directory])
      expect(report).not.toContain(private_);
    expect(report).toContain('project 1');
    await test.call('journal.clear');
    expect(await test.call('journal.list')).toEqual([]);

    // Nor on the disk.
    const { dataDirectory } = test.folder.context;
    const config = path.join(test.folder.directory, 'config');
    for (const folder of [dataDirectory, config])
      for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }))
        if (entry.isFile()) {
          const content = await readFile(path.join(entry.parentPath, entry.name));
          for (const { token } of [test.home, test.site])
            expect(content.includes(token), entry.name).toBe(false);
        }
  });

  it('cleans the message of any error', async () => {
    const test = await createService();
    const { id } = await test.add();
    const { token } = test.home;
    const text = `${os.homedir()}/x: https://me:hunter2@a.example said ${token}`;
    test.desktop.openFolder = () => Promise.reject(new Error(text));
    const { code, message } = await test.fails('project.folder', { id });
    expect(code).toBe('unknown');
    expect(message).toMatch(/^~\/x: /);
    expect(message).not.toContain('hunter2');
    expect(message).not.toContain(token);
  });

  it('refuses what the interface does not ask', async () => {
    const test = await createService();
    const refused = async (method: string, input?: unknown): Promise<unknown> =>
      test.service.call(method, input);
    const failure = { failure: { code: 'invalid-input' } };
    expect(await refused('constructor')).toMatchObject(failure);
    expect(await refused('__proto__')).toMatchObject(failure);
    expect(await refused('projects.delete')).toMatchObject(failure);
    expect(await refused('project.open', { id: '../../etc' })).toMatchObject(failure);
    expect(await refused('project.open', { id: crypto.randomUUID() })).toMatchObject(failure);
    // The page never names a folder: the user chooses it in a window of the system.
    expect(await refused('setup.choose', { folder: '/etc' })).toMatchObject(failure);
    expect(await test.fails('setup.add', test.choices())).toMatchObject({
      code: 'project-changed',
    });
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'https://me:pw@a.example'])
      expect(await refused('app.link', { to: 'forgejo-token', url })).toMatchObject(failure);
    expect(test.opened).toEqual([]);
    await test.call('app.link', { to: 'forgejo-token', url: 'https://git.example/forge/' });
    expect(test.opened).toEqual(['https://git.example/forge/user/settings/applications']);
  });

  it('refuses a public repository for the complete project', async () => {
    const test = await createService();
    await test.call('setup.choose');
    test.home.setPrivate('shop', false);
    const before = await test.folder.snapshot();
    expect((await test.fails('setup.add', test.choices())).code).toBe('not-private');
    const url = test.home.repositoryUrl();
    const unsure = { private: { url, account: null, confirmed: false } };
    expect((await test.fails('setup.add', test.choices(unsure))).code).toBe('not-private');
    expect(await test.folder.snapshot()).toEqual(before);
    expect(await test.call('projects.list')).toEqual([]);
    // Leaving is possible: nothing is still under way.
    expect(test.service.busy).toBe(false);
  });

  it('sends one side when the token of the other is missing', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.secrets.delete(test.accounts.site);
    test.restart();
    const outcome = await test.call('project.send', { id, message: 'x' });
    expect(outcome.private.status).toBe('sent');
    expect(outcome.public).toMatchObject({
      status: 'failed',
      failure: { code: 'authentication-failed' },
    });
    expect((await test.call('accounts.list')).map((account) => account.hasToken)).toEqual([
      true,
      false,
    ]);
    const { canRetry, public: side } = await test.call('project.open', { id });
    expect([canRetry, side?.state]).toEqual([true, 'failed']);

    await test.call('accounts.renew', { id: test.accounts.site, token: test.site.token });
    const second = await test.call('project.retry', { id });
    expect(second.public.status).toBe('sent');
    expect(await files(test.site.folder())).not.toContain('.env');
  });

  it('works offline', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.call('project.send', { id, message: 'x' });
    test.home.down = true;
    test.site.down = true;
    const [listed] = await test.call('projects.list');
    expect(listed?.private.state).toBe('up-to-date');
    const checked = await test.call('project.check', { id });
    expect([checked.private.state, checked.public?.state]).toEqual(['offline', 'offline']);
    expect((await test.call('project.history', { id })).length).toBe(1);
    test.home.down = false;
    test.site.down = false;
    const again = await test.call('project.check', { id });
    expect([again.private.state, again.public?.state]).toEqual(['up-to-date', 'up-to-date']);
  });

  it('runs one operation at a time on a project', async () => {
    const test = await createService();
    const { id } = await test.add();
    const sending = test.call('project.send', { id, message: 'x' });
    await vi.waitFor(() => {
      expect(test.steps.length).toBeGreaterThan(0);
    });
    expect(test.service.busy).toBe(true);
    expect((await test.fails('project.send', { id, message: 'y' })).code).toBe('locked');
    expect((await test.call('project.open', { id })).busy).toBe(true);
    expect((await test.call('projects.list'))[0]?.busy).toBe(true);
    expect((await sending).public.status).toBe('sent');
    expect(test.service.busy).toBe(false);
    expect((await test.call('project.open', { id })).busy).toBe(false);
  });

  it('can be cancelled, then sent again', async () => {
    const test = await createService();
    const { id } = await test.add();
    const sending = test.service.call('project.send', { id, message: 'x' });
    await vi.waitFor(() => {
      expect(test.steps.length).toBeGreaterThan(0);
    });
    await test.call('project.cancel', { id });
    await sending;
    expect((await test.call('journal.list'))[0]?.outcome).toBe('cancelled');
    const outcome = await test.call('project.send', { id, message: 'x' });
    expect([outcome.private.status, outcome.public.status]).toEqual(['sent', 'sent']);
  });

  it('says that the folder is gone, and can still forget the project', async () => {
    const test = await createService();
    const { id } = await test.add();
    await rename(test.folder.project, `${test.folder.project} moved`);
    expect((await test.call('projects.list'))[0]?.failure?.code).toBe('folder-missing');
    const everything: Method[] = ['project.open', 'project.history', 'project.privateFiles'];
    for (const method of everything)
      expect(await test.service.call(method, { id })).toMatchObject({
        failure: { code: 'folder-missing' },
      });
    // A folder of the same name is not the project.
    await mkdir(test.folder.project);
    expect((await test.call('projects.list'))[0]?.failure).not.toBeNull();
    await test.call('project.remove', { id, restoreGit: false });
    expect(await test.call('projects.list')).toEqual([]);
  });
});
