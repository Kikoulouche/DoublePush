import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openProject } from '../../src/core/projects/project';
import {
  addProject,
  connectPublic,
  recoverSetups,
  removeProject,
} from '../../src/core/projects/setup';
import { createClean, createFolder, createMixed } from '../helpers/folder';
import { allObjects } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';
import { send } from '../helpers/setup-steps';

describe('a public side added later', () => {
  it.each([
    ['empty', createFolder],
    ['clean', createClean],
    ['mixed', createMixed],
  ] as const)('works for a project that was %s, and can be undone', async (situation, create) => {
    const folder = await create();
    const before = await folder.snapshot();
    const { record } = await addProject(
      await folder.analyze(null),
      { ...folder.choices, privateOnly: true, gitignore: '.env\n' },
      folder.context,
    );
    const options = { id: record.id, url: folder.publicServer };
    // The remote is chosen by its address here, so the analysis is told which one it is.
    const analysis = await folder.analyze(situation === 'empty' ? null : 'github');
    const connected = await connectPublic(analysis, options, folder.context);
    expect(connected.exposed).toEqual([]);
    expect(connected.record.publicRemote).not.toBeNull();
    await expect(connectPublic(analysis, options, folder.context)).rejects.toMatchObject({
      code: 'already-added',
    });

    await recoverSetups(folder.context.dataDirectory);
    await send(folder, await openProject(record.id, folder.context));
    expect((await allObjects(folder.project)).includes(FAKE.envValue)).toBe(false);

    await removeProject(folder.context.dataDirectory, record.id, { restoreGit: true });
    const after = await folder.snapshot();
    const configFile = path.join('.git', 'config');
    if (situation === 'mixed')
      expect({ ...after, [configFile]: '' }).toEqual({ ...before, [configFile]: '' });
    else if (situation === 'empty') expect(after).toEqual(before);
  });
});
