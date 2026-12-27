import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exists } from '../../src/core/projects/copy';
import { install } from '../../src/core/projects/dependencies';
import { findProgram } from '../../src/platform/programs';
import { createFolder } from '../helpers/folder';
import { temporaryDirectory } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';
import { createService, type TestService } from '../helpers/service';

/** The project added and sent, then recovered by another service with the same accounts. */
async function twoComputers(): Promise<{
  first: TestService;
  id: string;
  second: TestService;
  /** The same project on the second computer. */
  other: string;
  root: string;
}> {
  const first = await createService();
  const { id } = await first.add();
  await first.call('project.send', { id, message: 'First' });
  const second = await createService(createFolder);
  const accounts: string[] = [];
  for (const { url, token } of [first.home, first.site]) {
    const account = { kind: 'forgejo', url, token, allowInsecure: true, authority: null } as const;
    accounts.push((await second.call('accounts.add', account)).account.id);
  }
  const [home = '', site = ''] = accounts;
  const parent = path.join(second.folder.directory, 'projects');
  await mkdir(parent);
  second.desktop.chooseFolder = () => Promise.resolve(parent);
  const found = await second.call('recover.download', {
    url: first.home.repositoryUrl(),
    account: home,
    allowInsecure: false,
  });
  expect(found).toMatchObject({ name: 'Shop', branch: 'main', files: 4, impossible: [] });
  expect(await second.call('recover.choose')).toBe(parent);
  const { id: other } = await second.call('recover.place', {
    name: found.name,
    folder: 'shop',
    public: { kind: 'address', url: first.site.repositoryUrl(), account: site },
    confirmed: false,
    confirmDiverged: false,
  });
  return { first, id, second, other, root: path.join(parent, 'shop') };
}

describe('two computers, through the interface', () => {
  it('recovers a project, sends from it, and receives on the first one', async () => {
    const { first, id, second, other, root } = await twoComputers();
    const project = await second.call('project.open', { id: other });
    expect(project).toMatchObject({
      name: 'Shop',
      changes: 0,
      private: { state: 'up-to-date' },
      public: { state: 'up-to-date' },
      conflicts: [],
      traps: [],
    });
    await writeFile(path.join(root, 'src/new.js'), 'new\n');
    await writeFile(path.join(root, '.env'), `API_SECRET=${FAKE.envValue}\nTHEIRS=1\n`);
    const sent = await second.call('project.send', { id: other, message: 'Second' });
    expect([sent.private.status, sent.public.status]).toEqual(['sent', 'sent']);

    const checked = await first.call('project.check', { id });
    expect([checked.private.state, checked.public?.state]).toEqual(['behind', 'behind']);
    first.steps.length = 0;
    const outcome = await first.call('project.receive', { id, decisions: {} });
    expect(outcome.received).toMatchObject({ changed: 2, notices: [], exposed: false });
    expect(first.steps.map(({ step }) => step)).toEqual([
      'contacting',
      'saving',
      'merging',
      'applying',
    ]);
    const after = await first.call('project.open', { id });
    expect([after.private.state, after.public?.state, after.changes]).toEqual([
      'up-to-date',
      'up-to-date',
      0,
    ]);
    const [entry] = await first.call('journal.list');
    expect(entry).toMatchObject({ action: 'receive', outcome: 'ok' });
    expect(JSON.stringify(entry)).not.toContain(FAKE.envValue);
    expect(JSON.stringify(entry)).not.toContain(first.home.token);
  });

  it('decides conflicts: by key, and in the editor', async () => {
    const { first, id, second, other, root } = await twoComputers();
    await writeFile(path.join(root, '.env'), 'API_SECRET=value-there\n');
    await writeFile(path.join(root, 'src/app.js'), 'theirs\n');
    await second.call('project.send', { id: other, message: 'Second' });
    await first.folder.write('.env', 'API_SECRET=value-here\n');
    await first.folder.write('src/app.js', 'mine\n');

    const { conflicts, received } = await first.call('project.receive', { id, decisions: {} });
    expect(received).toBeNull();
    expect(conflicts.map(({ path: file }) => file)).toEqual(['.env', 'src/app.js']);
    expect(JSON.stringify(conflicts)).not.toContain('value-');
    // Still there when the page is opened again.
    expect((await first.call('project.open', { id })).conflicts).toEqual(conflicts);
    expect((await first.call('journal.list'))[0]).toMatchObject({ outcome: 'waiting' });

    const [env = '', code = ''] = conflicts.map((conflict) => conflict.id);
    expect(
      await first.call('project.conflictKey', { id, conflict: env, key: 'API_SECRET' }),
    ).toEqual({ mine: 'value-here', theirs: 'value-there' });
    // Locked in the settings: neither the page nor anything else can ask for the values.
    await first.call('app.settings', { valuesLocked: true });
    const secret = { id, conflict: env, key: 'API_SECRET' };
    expect((await first.fails('project.conflictKey', secret)).code).toBe('values-locked');
    expect((await first.fails('project.conflictTexts', { id, conflict: env })).code).toBe(
      'values-locked',
    );
    expect(await first.call('project.conflictTexts', { id, conflict: code })).toEqual({
      mine: 'mine\n',
      theirs: 'theirs\n',
    });
    const decisions = {
      [env]: { choice: 'keys', keys: { API_SECRET: 'theirs' } },
      [code]: { choice: 'edited' },
    } as const;
    // The editor was never opened, then the marks are still there.
    expect((await first.fails('project.receive', { id, decisions })).code).toBe(
      'conflict-unresolved',
    );
    await first.call('project.conflictEditor', { id, conflict: code });
    const file = first.opened.at(-1) ?? '';
    // A text file, whatever it is: nothing could start it.
    expect(path.basename(file)).toBe('app.js.txt');
    expect(file.startsWith(first.folder.context.dataDirectory)).toBe(true);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o077).toBe(0);
    expect(await readFile(file, 'utf8')).toContain('<<<<<<< This computer');
    expect((await first.fails('project.receive', { id, decisions })).code).toBe(
      'conflict-unresolved',
    );
    await writeFile(file, 'both\n');
    // Opened again: what was typed stays.
    await first.call('project.conflictEditor', { id, conflict: code });
    expect(await readFile(file, 'utf8')).toBe('both\n');

    const outcome = await first.call('project.receive', { id, decisions });
    expect(outcome.conflicts).toEqual([]);
    const read = (name: string): Promise<string> =>
      readFile(path.join(first.folder.project, name), 'utf8');
    expect(await read('.env')).toBe('API_SECRET=value-there\n');
    expect(await read('src/app.js')).toBe('both\n');
    expect(await exists(file)).toBe(false);
    expect((await first.call('project.open', { id })).conflicts).toEqual([]);
  });

  it('can leave conflicts for later, even after a restart', async () => {
    const { first, id, second, other, root } = await twoComputers();
    await writeFile(path.join(root, 'src/app.js'), 'theirs\n');
    await second.call('project.send', { id: other, message: 'Second' });
    await first.folder.write('src/app.js', 'mine\n');
    const { conflicts } = await first.call('project.receive', { id, decisions: {} });
    await first.call('project.leaveConflicts', { id });
    expect((await first.call('project.open', { id })).conflicts).toEqual([]);
    expect(await readFile(path.join(first.folder.project, 'src/app.js'), 'utf8')).toBe('mine\n');
    first.restart();
    const again = await first.call('project.receive', { id, decisions: {} });
    expect(again.conflicts).toEqual(conflicts);
    const unknown = { id, conflict: '0'.repeat(64) };
    expect((await first.fails('project.conflictTexts', unknown)).code).toBe('project-changed');
  });

  it('says what one unreachable server changes', async () => {
    const { first, id, second, other, root } = await twoComputers();
    await writeFile(path.join(root, 'src/new.js'), 'new\n');
    await second.call('project.send', { id: other, message: 'Second' });
    first.site.down = true;
    const { received } = await first.call('project.receive', { id, decisions: {} });
    expect(received).toMatchObject({
      private: { status: 'received' },
      public: { status: 'failed', failure: { code: 'server-unreachable' } },
      notices: ['public-work-missing'],
    });
    expect((await first.call('project.open', { id })).public?.state).toBe('offline');
    first.site.down = false;
  });
});

describe('between Windows and Linux', () => {
  it('warns about names and line endings, and fixes the latter', async () => {
    const test = await createService();
    const { id } = await test.add();
    await test.folder.write('.env', 'API_SECRET=one\r\nOTHER=two\r\n');
    await test.folder.write('src/aux.js', 'x\n');
    if (process.platform === 'linux') {
      await test.folder.write('README.md', 'x\n');
      await test.folder.write('Readme.md', 'x\n');
    }
    const { traps } = await test.call('project.open', { id });
    expect(traps.map(({ kind }) => kind)).toEqual([
      'windows-name',
      ...(process.platform === 'linux' ? ['same-name'] : []),
      'env-line-endings',
    ]);
    expect(traps.at(-1)?.files).toEqual(['.env']);
    const fixed = await test.call('project.lineEndings', { id });
    expect(fixed.traps.map(({ kind }) => kind)).not.toContain('env-line-endings');
    const read = (name: string): Promise<string> =>
      readFile(path.join(test.folder.project, name), 'utf8');
    expect(await read('.env')).toBe('API_SECRET=one\nOTHER=two\n');
    expect(await read('.gitattributes')).toContain('eol=lf');
    // Nothing of this stops a send, and it is said once.
    await test.call('project.send', { id, message: 'x' });
    expect((await test.call('project.open', { id })).traps).toEqual([]);
  });
});

describe('the dependencies', () => {
  // With a script instead of a program, which Windows would not start.
  it.skipIf(process.platform === 'win32')('are installed only when asked for', async () => {
    const test = await createService();
    const { id } = await test.add();
    expect(await test.call('project.installers', { id })).toEqual([]);
    const bin = await temporaryDirectory();
    const former = process.env['PATH'] ?? '';
    process.env['PATH'] = `${bin}${path.delimiter}${former}`;
    try {
      const proof = path.join(bin, 'ran');
      const program = `#!/bin/sh\necho "$PWD $*" >> '${proof}'\n[ ! -e fail ]\n`;
      await writeFile(path.join(bin, 'cargo'), program);
      await chmod(path.join(bin, 'cargo'), 0o755);
      await test.folder.write('Cargo.lock', '');
      // Its own program must never be the one that starts.
      await test.folder.write('cargo', `#!/bin/sh\ntouch '${proof}-bad'\n`);
      await chmod(path.join(test.folder.project, 'cargo'), 0o755);
      expect(await test.call('project.installers', { id })).toEqual([
        { id: 'cargo', file: 'Cargo.lock', command: 'cargo fetch --locked' },
      ]);
      expect(await readdir(bin)).toEqual(['cargo']);
      await test.call('project.install', { id, installer: 'cargo' });
      expect(await readFile(proof, 'utf8')).toContain('fetch --locked');
      await test.folder.write('fail', '');
      const failure = await test.fails('project.install', { id, installer: 'cargo' });
      expect(failure.code).toBe('command-failed');
      expect(await readdir(bin)).toEqual(['cargo', 'ran']);
      await expect(install(test.folder.project, 'npm', undefined)).rejects.toThrow('not available');
    } finally {
      process.env['PATH'] = former;
    }
  });

  it('never come from a relative folder, nor through a shell on Windows', async () => {
    const bin = await temporaryDirectory();
    for (const name of ['pnpm.cmd', 'npm.cmd', 'node.exe', 'uv.exe']) {
      await writeFile(path.join(bin, name), '');
      await chmod(path.join(bin, name), 0o755);
    }
    expect(await findProgram('pnpm', 'win32', bin)).toBeUndefined();
    expect(await findProgram('npm', 'win32', bin)).toBeUndefined();
    const script = path.join(bin, 'node_modules/npm/bin/npm-cli.js');
    await mkdir(path.dirname(script), { recursive: true });
    await writeFile(script, '');
    await chmod(script, 0o755);
    expect(await findProgram('npm', 'win32', bin)).toEqual({
      file: path.join(bin, 'node.exe'),
      args: [script],
    });
    expect(await findProgram('uv', 'win32', bin)).toMatchObject({ args: [] });
    expect(await findProgram('uv', 'win32', path.basename(bin))).toBeUndefined();
  });
});
