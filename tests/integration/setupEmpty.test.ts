import { describe, expect, it } from 'vitest';
import { openProject } from '../../src/core/projects/project';
import { addProject, removeProject } from '../../src/core/projects/setup';
import { pushComplete } from '../../src/core/sync/push';
import { recordComplete } from '../../src/core/sync/record';
import { createClean, createFolder, createMixed } from '../helpers/folder';
import { filesOf, rawGit } from '../helpers/sandbox';
import { add, send } from '../helpers/setup-steps';

describe('cases C and D', () => {
  it('creates both repositories and the .gitignore', async () => {
    const folder = await createFolder();
    const analysis = await folder.analyze();
    const choices = {
      ...folder.choices,
      publicUrl: folder.publicServer,
      gitignore: analysis.gitignore?.text,
    };
    const { record } = await addProject(analysis, choices, folder.context);
    await send(folder, await openProject(record.id, folder.context));
    expect((await filesOf(folder.publicServer)).sort()).toEqual(['.gitignore', 'src/app.js']);
  });

  it('leaves the folder as it was when undone, even without .git before', async () => {
    const folder = await createFolder();
    const before = await folder.snapshot();
    const { record } = await add(folder, { gitignore: '.env\n' });
    await removeProject(folder.context.dataDirectory, record.id, { restoreGit: true });
    expect(await folder.snapshot()).toEqual(before);
  });

  it('works without any public repository, on every situation', async () => {
    for (const create of [createFolder, createClean, createMixed]) {
      const folder = await create();
      const head = await rawGit(folder.project, 'rev-parse', 'HEAD');
      const { record } = await add(folder, { privateOnly: true });
      expect(record.publicRemote).toBeNull();
      const project = await openProject(record.id, folder.context);
      await recordComplete({
        complete: project.complete,
        source: project.repo,
        exclusions: record.exclusions,
        message: 'Saved',
      });
      await pushComplete({
        complete: project.complete,
        visibility: () => Promise.resolve('private'),
      });
      expect(await filesOf(folder.privateServer)).toContain('.env');
      // A .git that already had a history is kept.
      if (head.code === 0)
        expect(await folder.git('rev-parse', 'HEAD')).toBe(head.stdout.toString().trim());
    }
  });
});
