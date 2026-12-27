import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listContent } from '../../src/core/projects/copy';
import { listServer } from '../../src/core/git/remote';
import { withCredentials } from '../../src/core/credentials/server';
import { previewSend } from '../../src/core/sync/send';
import { allObjects, filesOf, okGit, rawGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';
import { createWorld, credentialHelper } from '../helpers/world';

describe('sending everything', () => {
  it('sends the whole project to one side, and the clean one to the other', async () => {
    const { folder, forgejo, github, send } = await createWorld();
    const steps: string[] = [];
    const result = await send({ message: 'First', onStep: (step) => steps.push(step) });
    expect(result).toMatchObject({ private: { status: 'sent' }, public: { status: 'sent' } });
    expect(steps).toEqual(['contacting', 'committing', 'sending-private', 'sending-public']);
    expect((await filesOf(forgejo.folder())).sort()).toEqual([
      '.doublepush.json',
      '.env',
      '.gitignore',
      'src/app.js',
    ]);
    expect((await filesOf(github.folder())).sort()).toEqual(['.gitignore', 'src/app.js']);
    expect((await allObjects(github.folder())).includes(FAKE.envValue)).toBe(false);

    // Nothing new: no empty commit, on either side.
    const again = await send();
    expect(again).toMatchObject({
      private: { status: 'up-to-date' },
      public: { status: 'up-to-date' },
    });
    // Something new on one side only.
    await folder.write('.env', 'OTHER=1\n');
    expect(await send({ message: 'Private' })).toMatchObject({
      private: { status: 'sent' },
      public: { status: 'up-to-date' },
    });
    expect(await okGit(github.folder(), 'log', '--format=%s', 'main')).toBe('First');
    expect(await okGit(forgejo.folder(), 'log', '--format=%s', 'main')).toBe('Private\nFirst');
  });

  it('takes commits made with other programs into account', async () => {
    const { folder, forgejo, github, send } = await createWorld();
    await folder.git('add', '.gitignore', 'src/app.js');
    await folder.git('commit', '-q', '-m', 'By hand');
    const result = await send({ message: 'Saved' });
    expect(result).toMatchObject({ private: { status: 'sent' }, public: { status: 'sent' } });
    expect(await okGit(github.folder(), 'log', '--format=%s', 'main')).toBe('By hand');
    const commit = await folder.git('rev-parse', 'HEAD');
    expect(await okGit(forgejo.folder(), 'log', '-1', '--format=%B', 'main')).toContain(
      `Commit-Public: ${commit}`,
    );
  });

  it('can send one side only', async () => {
    const { github, send } = await createWorld();
    expect(await send({ sides: ['private'] })).toMatchObject({
      private: { status: 'sent' },
      public: { status: 'skipped' },
    });
    expect((await allObjects(github.folder())).length).toBe(0);
  });
});

describe('the preview', () => {
  it('shows both sides, marks private files, and changes nothing', async () => {
    const { folder, project, send } = await createWorld();
    await send();
    await folder.write('src/app.js', 'changed');
    await folder.write('src/new.js', `x = '${FAKE.envValue}'`);
    await folder.write('apps/.env.local', `A=1\nAPI_SECRET=${FAKE.envValue}\n`);
    const before = [await folder.snapshot(), await listContent(project.complete.gitDir)];
    const preview = await previewSend(project);
    expect(preview.private.map((file) => [file.path, file.kind, file.private])).toEqual([
      ['apps/.env.local', 'added', true],
      ['src/app.js', 'modified', false],
      ['src/new.js', 'added', false],
    ]);
    expect(preview.public?.map((file) => file.path)).toEqual(['src/app.js', 'src/new.js']);
    expect(preview.findings).toHaveLength(1);
    expect(JSON.stringify(preview)).not.toContain(FAKE.envValue);
    expect([await folder.snapshot(), await listContent(project.complete.gitDir)]).toEqual(before);
  });
});

describe('tokens', () => {
  it('are in no file, no argument and no variable during a send', async () => {
    const { folder, forgejo, github, send, project } = await createWorld();
    // A hook of the project sees what any program started by Git can see.
    const trace = path.join(folder.directory, 'trace.txt').replaceAll('\\', '/');
    const hook = path.join(folder.project, '.git/hooks/pre-push.before-doublepush');
    const list =
      process.platform === 'win32'
        ? 'powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process | Select-Object -ExpandProperty CommandLine"'
        : 'ps -eo args';
    await writeFile(hook, `#!/bin/sh\n{ env; ${list}; } > '${trace}' 2>&1\n`);
    await chmod(hook, 0o755);
    const result = await send();
    expect(result.public.status).toBe('sent');
    expect(result.private.status).toBe('sent');

    const { readFile } = await import('node:fs/promises');
    const seen = await readFile(trace, 'utf8');
    expect(seen).toContain('DOUBLEPUSH_ASK_KEY');
    // The programs are really listed.
    expect(seen).toMatch(/git.* push/);
    const folders = [folder.project, folder.context.dataDirectory, project.complete.gitDir];
    const contents = await Promise.all(
      folders.map(async (root) => {
        const names = [...(await listContent(root)).entries()];
        const files = names.filter(([, kind]) => kind.startsWith('file'));
        return Promise.all(files.map(([name]) => readFile(path.join(root, name), 'latin1')));
      }),
    );
    for (const { token } of [forgejo, github]) {
      for (const text of [seen, ...contents.flat()]) expect(text).not.toContain(token);
      expect(JSON.stringify(result)).not.toContain(token);
    }
  });

  it('are given for their own repository only', async () => {
    const { folder, forgejo } = await createWorld();
    const url = forgejo.repositoryUrl();
    const credentials = { url, username: 'me', token: forgejo.token };
    const answers = await withCredentials(credentials, credentialHelper, async (auth) => {
      const { runGit } = await import('../../src/core/git/run');
      const fill = async (target: string, env = auth.env): Promise<string> => {
        const { stdout } = await runGit([...auth.prefix, 'credential', 'fill'], {
          cwd: folder.directory,
          input: `url=${target}\n\n`,
          env,
          okCodes: [128],
        });
        return stdout.toString();
      };
      return {
        right: await fill(url),
        otherRepository: await fill(forgejo.repositoryUrl('other')),
        otherHost: await fill(url.replace('127.0.0.1', 'localhost')),
        otherPort: await fill(url.replace(/:\d+\//, ':1/')),
        wrongKey: await fill(url, { ...auth.env, DOUBLEPUSH_ASK_KEY: 'x' }),
      };
    });
    const { right, ...others } = answers;
    expect(right).toContain(forgejo.token);
    for (const [name, answer] of Object.entries(others)) expect(answer, name).toBe('');
  });

  it('are received even after an empty line, as Electron writes one', async () => {
    const { folder, forgejo } = await createWorld();
    const program = path.join(folder.directory, 'electron');
    await writeFile(
      program,
      `#!/bin/sh\nprintf '\\r\\n'\nexec '${credentialHelper.command}' "$@"\n`,
    );
    await chmod(program, 0o755);
    const url = forgejo.repositoryUrl();
    const credentials = { url, username: 'me', token: forgejo.token };
    const helper = { command: program, args: credentialHelper.args };
    const list = withCredentials(credentials, helper, (auth) =>
      listServer(url, { cwd: folder.directory, auth }),
    );
    await expect(list).resolves.toEqual([]);
  });

  it('are not needed by the push of another program, which stays checked', async () => {
    const { folder, github, send } = await createWorld();
    await send();
    await folder.write('src/app.js', FAKE.github);
    await folder.git('commit', '-q', '-am', 'Leak');
    const address = github.repositoryUrl().replace('//', `//me:${github.token}@`);
    const result = await rawGit(folder.project, 'push', address, 'main');
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('GitHub token');
    // A clean one goes through, to this address as well.
    await folder.write('src/app.js', 'clean\n');
    await folder.git('commit', '-q', '-a', '--amend', '-m', 'Clean');
    const clean = await rawGit(folder.project, 'push', address, 'main');
    expect(clean.stderr).not.toContain('DoublePush');
    expect(clean.code).toBe(0);
  });
});
