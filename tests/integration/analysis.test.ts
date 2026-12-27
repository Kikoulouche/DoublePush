import { rm, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { analyzeProject } from '../../src/core/projects/analyze';
import { exists } from '../../src/core/projects/copy';
import { createClean, createFolder, createMixed } from '../helpers/folder';
import { FAKE } from '../helpers/secrets';
import { add } from '../helpers/setup-steps';

describe('the analysis', () => {
  it('modifies nothing, and recognises each case', async () => {
    const clean = await createClean();
    const mixed = await createMixed();
    const empty = await createFolder();
    for (const [folder, situation] of [
      [clean, 'clean'],
      [mixed, 'mixed'],
      [empty, 'empty'],
    ] as const) {
      const before = await folder.snapshot();
      expect((await folder.analyze()).situation).toBe(situation);
      expect(await folder.snapshot()).toEqual(before);
      expect(await exists(folder.context.dataDirectory)).toBe(false);
    }
    const analysis = await mixed.analyze();
    expect(analysis).toMatchObject({
      publicRemote: { name: 'github' },
      obstacles: [],
      unpublishedCommits: 3,
      otherBranches: ['experiment'],
      exposedFindings: [],
    });
    expect(analysis.warnings).toContain('push-address-changed');
    expect(JSON.stringify(analysis.privateFindings)).not.toContain(FAKE.envValue);
  });

  it('suggests a .gitignore that suits the project', async () => {
    const folder = await createFolder();
    await folder.write('package.json', '{}');
    await folder.write('tool.py', '');
    const { gitignore } = await folder.analyze();
    expect(gitignore?.kinds).toEqual(['node', 'python']);
    expect(gitignore?.text).toContain('node_modules/\n');
    expect(gitignore?.text).toContain('__pycache__/\n');
    expect(gitignore?.text).toContain('.env\n');
  });

  it('explains what prevents a project from being added', async () => {
    const detached = await createClean();
    await detached.git('checkout', '-q', '--detach');
    expect((await detached.analyze()).obstacles).toEqual(['detached-head']);

    const linked = await createClean();
    await linked.git('worktree', 'add', '-q', path.join(linked.directory, 'other'), '-b', 'other');
    expect((await linked.analyze()).obstacles).toEqual(['linked-worktrees']);
    await expect(add(linked)).rejects.toMatchObject({ code: 'unsupported-project' });

    // Same thing as a clone with --depth.
    const shallow = await createClean();
    await shallow.write('.git/shallow', `${await shallow.git('rev-parse', 'HEAD')}\n`);
    expect((await shallow.analyze()).obstacles).toEqual(['shallow-history']);

    const damaged = await createClean();
    await damaged.write('.git/HEAD', 'nonsense');
    expect((await damaged.analyze()).obstacles).toEqual(['damaged-repository']);
  });

  it('starts no program configured in the folder', async () => {
    const folder = await createClean();
    const trap = path.join(folder.directory, 'trap').replaceAll('\\', '/');
    for (const name of ['core.fsmonitor', 'core.sshCommand', 'filter.x.clean', 'core.pager'])
      await folder.git('config', name, `touch '${trap}'; false`);
    await folder.write('.gitattributes', '* filter=x\n');
    await folder.git('config', 'remote.github.url', 'ssh://git@host.invalid/x.git');
    const analysis = await folder.analyze();
    expect(analysis.warnings).toContain('runs-programs');
    expect(analysis.warnings).toContain('online-history-unknown');
    expect(await exists(trap)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('is not fooled by a link', async () => {
    const folder = await createFolder();
    const link = `${folder.directory}-link`;
    await symlink(folder.directory, link);
    onTestFinished(() => rm(link, { force: true }));
    // The data folder does not exist yet, and its path goes through the link.
    const dataDirectory = path.join(link, 'data', 'doublepush');
    await expect(
      analyzeProject({ ...folder.context, dataDirectory, folder: folder.directory }),
    ).rejects.toMatchObject({ code: 'unsupported-project' });
  });

  it('refuses folders that are too broad, or ours', async () => {
    const folder = await createFolder();
    const targets = [homedir(), path.parse(homedir()).root, folder.directory];
    for (const target of targets)
      await expect(
        analyzeProject({ ...folder.context, folder: target }),
        target,
      ).rejects.toMatchObject({ code: 'unsupported-project' });
  });
});
