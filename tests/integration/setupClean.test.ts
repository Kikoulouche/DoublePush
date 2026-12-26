import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openProject } from '../../src/core/projects/project';
import { listProjects } from '../../src/core/projects/record';
import { addProject, describeSetup, removeProject } from '../../src/core/projects/setup';
import { createClean } from '../helpers/folder';
import { filesOf, okGit } from '../helpers/sandbox';
import { add, send } from '../helpers/setup-steps';

describe('case A, a clean repository', () => {
  it('keeps .git, and starts the complete repository from its history', async () => {
    const folder = await createClean();
    const { record, exposed } = await add(folder);
    expect(exposed).toEqual([]);
    expect(await folder.git('log', '--format=%s')).toBe('Second\nFirst');
    const project = await openProject(record.id, folder.context);
    expect(project.hookRepaired).toBe(false);
    await send(folder, project);
    expect(await okGit(folder.privateServer, 'log', '--format=%s', 'main')).toBe(
      'Sent\nSecond\nFirst',
    );
    expect(await filesOf(folder.privateServer)).toContain('.doublepush.json');
    await expect(add(folder)).rejects.toMatchObject({ code: 'already-added' });
  });

  it('is undone without a trace', async () => {
    const folder = await createClean();
    await folder.write('.git/hooks/pre-push', '#!/bin/sh\nexit 0\n');
    await folder.git('config', 'remote.github.pushurl', 'no_push');
    await folder.git('remote', 'add', 'forge', folder.privateServer);
    await folder.git('config', 'branch.main.remote', 'forge');
    const settings = async (): Promise<string[]> =>
      (await folder.git('config', '--local', '--list')).split('\n').sort();
    const config = await settings();
    const before = await folder.snapshot();

    const analysis = await folder.analyze();
    const plan = describeSetup(analysis, folder.choices);
    expect(plan.steps).toEqual([
      'clone-git-to-private',
      'allow-public-push',
      'remove-private-remote',
      'write-project-file',
      'install-protections',
    ]);
    const { record } = await addProject(analysis, folder.choices, folder.context);
    expect(await folder.git('remote')).toBe('github');
    await openProject(record.id, folder.context);

    const { kept } = await removeProject(folder.context.dataDirectory, record.id, {
      restoreGit: true,
    });
    expect(kept).toHaveLength(1);
    expect(await settings()).toEqual(config);
    const after = await folder.snapshot();
    // The same settings may be written in another order.
    const configFile = path.join('.git', 'config');
    expect({ ...after, [configFile]: '' }).toEqual({ ...before, [configFile]: '' });
    expect(await listProjects(folder.context.dataDirectory)).toEqual([]);
  });
});
