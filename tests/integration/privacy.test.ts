import { chmod, symlink } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Allowances } from '../../src/core/security/allowances';
import { formatFindings } from '../../src/core/security/report';
import { allObjects, createSandbox, filesOf, okGit, type Sandbox } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

/** Rule number one, checked on every object, reachable or not, on both public sides. */
async function expectNothingLeaked(sandbox: Sandbox, secret = FAKE.envValue): Promise<void> {
  expect((await allObjects(sandbox.project)).includes(secret), 'in .git').toBe(false);
  expect((await allObjects(sandbox.publicServer)).includes(secret), 'on the server').toBe(false);
}

describe('a .env file', () => {
  it.each([
    ['a correct .gitignore', '.env\n', '.env'],
    ['no .gitignore', null, '.env'],
    ['an empty .gitignore', '', '.env'],
    ['a useless .gitignore', 'nothing-relevant\n', '.env'],
    ['a name in upper case', '.env\n', '.ENV'],
    ['a deep folder', '', 'apps/api/.env.production'],
  ])('goes to the private side only, with %s', async (_, gitignore, file) => {
    const sandbox = await createSandbox({ gitignore });
    // On Windows, both names are the same file, and it would keep the first one.
    if (file === '.ENV') await sandbox.remove('.env');
    await sandbox.write(file, `API_SECRET=${FAKE.envValue}\n`);

    expect((await sandbox.commitPublic()).status).toBe('committed');
    expect((await sandbox.sendPublic()).status).toBe('sent');
    expect((await sandbox.commitComplete()).status).toBe('committed');
    expect(await sandbox.sendComplete()).toBe('sent');

    expect(await filesOf(sandbox.privateServer)).toContain(file);
    expect(await filesOf(sandbox.publicServer)).toContain('src/app.js');
    expect(await filesOf(sandbox.publicServer)).not.toContain(file);
    await expectNothingLeaked(sandbox);
  });

  it('blocks the public side when .gitignore explicitly lets it through', async () => {
    const sandbox = await createSandbox({ gitignore: '!.env\n' });
    const record = await sandbox.commitPublic();
    expect(record.status).toBe('blocked');
    expect(record.check.blocking).toContainEqual(
      expect.objectContaining({ barrier: 'forbidden-file', rule: '.env' }),
    );
    await expectNothingLeaked(sandbox);

    // The private side goes on.
    expect((await sandbox.commitComplete()).status).toBe('committed');
    expect(await sandbox.sendComplete()).toBe('sent');
    expect(await filesOf(sandbox.privateServer)).toContain('.env');
  });

  it('blocks when another program already tracked it, until it is removed from tracking', async () => {
    const sandbox = await createSandbox();
    await okGit(sandbox.project, 'add', '-f', '.env');
    expect((await sandbox.commitPublic()).status).toBe('blocked');

    await okGit(sandbox.project, 'rm', '-q', '--cached', '.env');
    expect((await sandbox.commitPublic()).status).toBe('committed');
    expect(await filesOf(sandbox.project)).not.toContain('.env');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'blocks the public side when it cannot be read, and reports it on the private side',
    async () => {
      const sandbox = await createSandbox();
      await chmod(path.join(sandbox.project, '.env'), 0);
      await expect(sandbox.commitPublic()).rejects.toMatchObject({ code: 'check-failed' });
      const record = await sandbox.commitComplete();
      expect(record.status).toBe('committed');
      expect(record.skipped).toEqual([{ path: '.env', reason: 'unreadable' }]);
    },
  );
});

describe('tracked files that .gitignore excludes', () => {
  it('blocks', async () => {
    const sandbox = await createSandbox();
    await sandbox.write('notes/private.txt', 'one');
    expect((await sandbox.commitPublic()).status).toBe('committed');
    await sandbox.write('.gitignore', '.env\nnotes/\n');
    await sandbox.write('notes/private.txt', 'two');
    const { status, check } = await sandbox.commitPublic();
    expect(status).toBe('blocked');
    expect(check.blocking[0]).toMatchObject({
      barrier: 'tracked-but-ignored',
      place: { path: 'notes/private.txt' },
    });
  });
});

describe('secrets in contents', () => {
  it.each(Object.entries(FAKE))('blocks before %s enters .git', async (_, secret) => {
    const sandbox = await createSandbox();
    await sandbox.write('src/config.js', `\nexport const value = "${secret}";\n`);
    const { status, check } = await sandbox.commitPublic();
    expect(status).toBe('blocked');
    expect(check.blocking[0]).toMatchObject({ place: { path: 'src/config.js', line: 2 } });
    // The report never repeats the secret.
    expect(JSON.stringify(check)).not.toContain(secret);
    expect(formatFindings(check.blocking, 'fr')).not.toContain(secret);
    await expectNothingLeaked(sandbox, secret);
    // The index is as it was.
    expect(await okGit(sandbox.project, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('finds a value in a commit message, a file name, a link and .env.example', async () => {
    const sandbox = await createSandbox();
    expect((await sandbox.commitPublic(`Use ${FAKE.envValue}`)).status).toBe('blocked');

    await sandbox.write(`${FAKE.envValue}.txt`, 'x');
    const named = await sandbox.commitPublic();
    expect(named.status).toBe('blocked');
    expect(JSON.stringify(named.check)).not.toContain(FAKE.envValue);
    await sandbox.remove(`${FAKE.envValue}.txt`);

    await sandbox.write('.env.example', `API_SECRET=${FAKE.envValue}\n`);
    expect((await sandbox.commitPublic()).status).toBe('blocked');
    await sandbox.write('.env.example', 'API_SECRET=\n');

    if (process.platform !== 'win32') {
      await symlink(`/srv/${FAKE.envValue}`, path.join(sandbox.project, 'link'));
      expect((await sandbox.commitPublic()).status).toBe('blocked');
      await sandbox.remove('link');
    }
    expect((await sandbox.commitPublic()).status).toBe('committed');
    expect(await filesOf(sandbox.project)).toContain('.env.example');
    await expectNothingLeaked(sandbox);
  });

  it('finds a secret added by another program, then removed', async () => {
    const sandbox = await createSandbox();
    await sandbox.commitPublic();
    await sandbox.sendPublic();
    await sandbox.write('src/config.js', `x = "${FAKE.github}"`);
    await okGit(sandbox.project, 'add', 'src/config.js');
    await okGit(sandbox.project, 'commit', '-q', '-m', 'Add');
    await okGit(sandbox.project, 'rm', '-q', 'src/config.js');
    await okGit(sandbox.project, 'commit', '-q', '-m', 'Remove');

    const result = await sandbox.sendPublic();
    expect(result.status).toBe('blocked');
    expect(result.check?.blocking[0]).toMatchObject({ rule: 'github-token' });
    expect((await allObjects(sandbox.publicServer)).includes(FAKE.github)).toBe(false);
  });

  it('finds a secret that only exists in a merge commit', async () => {
    const sandbox = await createSandbox();
    await sandbox.commitPublic();
    await sandbox.sendPublic();
    await okGit(sandbox.project, 'checkout', '-q', '-b', 'side');
    await okGit(sandbox.project, 'commit', '-q', '--allow-empty', '-m', 'Side');
    await okGit(sandbox.project, 'checkout', '-q', 'main');
    await okGit(sandbox.project, 'commit', '-q', '--allow-empty', '-m', 'Main');
    await okGit(sandbox.project, 'merge', '-q', '--no-commit', 'side');
    await sandbox.write('src/evil.js', FAKE.github);
    await okGit(sandbox.project, 'add', 'src/evil.js');
    await okGit(sandbox.project, 'commit', '-q', '-m', 'Merge');
    await okGit(sandbox.project, 'rm', '-q', 'src/evil.js');
    await okGit(sandbox.project, 'commit', '-q', '-m', 'Remove');
    expect((await sandbox.sendPublic()).status).toBe('blocked');
  });

  it('does not trust the memory of a remote that has changed address', async () => {
    const sandbox = await createSandbox();
    await sandbox.commitPublic();
    await sandbox.write('src/config.js', FAKE.github);
    await okGit(sandbox.project, 'add', 'src/config.js');
    await okGit(sandbox.project, 'commit', '-q', '-m', 'Add');
    // "origin/main" claims that these commits are online. They are, but elsewhere.
    await okGit(sandbox.project, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    expect((await sandbox.sendPublic()).status).toBe('blocked');
  });

  it('checks release notes', async () => {
    const guard = await (await createSandbox()).guard();
    expect(guard.checkReleaseNotes(`Key: ${FAKE.envValue}`).blocking).toHaveLength(1);
    expect(guard.checkReleaseNotes('First version').blocking).toHaveLength(0);
  });
});

describe('false alarms', () => {
  it('cover one content at one place, and nothing else', async () => {
    const sandbox = await createSandbox();
    await sandbox.write('tests/fixture.pem', 'not a real key\n');
    const first = await sandbox.commitPublic();
    // info/exclude hides it: nothing blocks, and it stays private.
    expect(first.status).toBe('committed');
    expect(await filesOf(sandbox.project)).not.toContain('tests/fixture.pem');

    await okGit(sandbox.project, 'add', '-f', 'tests/fixture.pem');
    const blocked = await sandbox.commitPublic();
    expect(blocked.check.blocking).toHaveLength(1);
    const [finding] = blocked.check.blocking;
    if (!finding) throw new Error('expected a finding');
    await (await Allowances.load(sandbox.store.allowances)).accept(finding);

    const accepted = await sandbox.commitPublic();
    expect(accepted.status).toBe('committed');
    expect((await sandbox.sendPublic()).status).toBe('sent');

    await sandbox.write('tests/fixture.pem', 'other content\n');
    expect((await sandbox.commitPublic()).status).toBe('blocked');
    await sandbox.write('tests/fixture.pem', 'not a real key\n');
    await sandbox.write('tests/copy.pem', 'not a real key\n');
    await okGit(sandbox.project, 'add', '-f', 'tests/copy.pem');
    expect((await sandbox.commitPublic()).status).toBe('blocked');
  });
});
