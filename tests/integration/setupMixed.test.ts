import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openProject } from '../../src/core/projects/project';
import { addProject, describeSetup, removeProject } from '../../src/core/projects/setup';
import { createMixed } from '../helpers/folder';
import { allObjects, okGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';
import { add, send } from '../helpers/setup-steps';

describe('case B, a mixed history', () => {
  it('moves the private history aside, and rebuilds .git from the public server', async () => {
    const folder = await createMixed();
    await folder.git('config', 'user.name', 'Local Name');
    const analysis = await folder.analyze();
    expect(describeSetup(analysis, folder.choices)).toEqual({
      steps: [
        'backup-git',
        'copy-git-to-private',
        'rebuild-git-from-public',
        'write-project-file',
        'install-protections',
      ],
      notices: ['unpublished-commits-become-changes', 'other-branches-stay-private'],
    });
    const { record, exposed } = await addProject(analysis, folder.choices, folder.context);
    expect(exposed).toEqual([]);

    // .git: the public history only, and not one private object.
    expect(await folder.git('log', '--all', '--format=%s')).toBe('First');
    expect(await folder.git('config', 'user.name')).toBe('Local Name');
    expect((await allObjects(folder.project)).includes(FAKE.envValue)).toBe(false);
    // The files are as they were.
    expect(await readFile(path.join(folder.project, 'src/app.js'), 'utf8')).toContain('third');
    expect(await folder.git('status', '--porcelain')).toBe('M src/app.js\n?? notes.txt');

    const project = await openProject(record.id, folder.context);
    await send(folder, project);
    expect(await okGit(folder.privateServer, 'log', '--format=%s', 'main')).toBe(
      'Sent\nThird\nPrivate settings\nSecond\nFirst',
    );
    expect(await okGit(folder.publicServer, 'log', '--format=%s', 'main')).toBe('Sent\nFirst');
  });

  it('comes back exactly as it was, and keeps what was done since', async () => {
    const folder = await createMixed();
    const before = await folder.snapshot();
    const { record } = await add(folder);
    await send(folder, await openProject(record.id, folder.context));

    const { dataDirectory } = folder.context;
    const { kept } = await removeProject(dataDirectory, record.id, { restoreGit: true });
    expect(await folder.snapshot()).toEqual(before);
    expect(kept).toHaveLength(2);
    expect(await okGit(kept[0] ?? '', 'log', '-1', '--format=%s')).toBe('Sent');
    expect(await okGit(kept[1] ?? '', 'log', '-1', '--format=%s', 'main')).toBe('Sent');
  });

  it('changes nothing when it fails', async () => {
    const folder = await createMixed();
    const before = await folder.snapshot();
    const failures: [string, () => Promise<unknown>][] = [
      [
        'repository-missing',
        () => add(folder, { publicUrl: path.join(folder.directory, 'missing.git') }),
      ],
      ['insecure-url', () => add(folder, { allowInsecure: false })],
      ['wrong-destination', () => add(folder, { privateUrl: folder.publicServer })],
      ['invalid-input', () => add(folder, { exclusions: ['a\nb'] })],
      [
        'project-changed',
        async () => {
          const analysis = await folder.analyze();
          return addProject({ ...analysis, state: 'x' }, folder.choices, folder.context);
        },
      ],
      [
        'aborted',
        async () => {
          const signal = AbortSignal.abort();
          return addProject(await folder.analyze(), folder.choices, { ...folder.context, signal });
        },
      ],
    ];
    for (const [code, run] of failures) {
      await expect(run(), code).rejects.toMatchObject({ code });
      expect(await folder.snapshot(), code).toEqual(before);
    }
    // Nothing is left behind on our side either.
    for (const name of ['projets', 'depots', 'sauvegardes'])
      expect(
        await readdir(path.join(folder.context.dataDirectory, name)).catch(() => []),
        name,
      ).toEqual([]);
  });

  it('asks before undoing commits that are only on the public server', async () => {
    const folder = await createMixed();
    const other = path.join(folder.directory, 'other');
    await okGit(folder.directory, 'clone', '-q', '-b', 'main', folder.publicServer, other);
    await okGit(other, 'commit', '-q', '--allow-empty', '-m', 'Elsewhere');
    await okGit(other, 'push', '-q', 'origin', 'main');
    expect((await folder.analyze()).warnings).toContain('online-history-unknown');
    await expect(add(folder)).rejects.toMatchObject({ code: 'public-diverged' });
    await add(folder, { confirmDiverged: true });
    expect(await folder.git('log', '-1', '--format=%s')).toBe('Elsewhere');
  });
});
