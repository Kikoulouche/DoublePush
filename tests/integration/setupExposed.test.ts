import { describe, expect, it } from 'vitest';
import { acknowledgeExposure, addProject, describeSetup } from '../../src/core/projects/setup';
import { createClean } from '../helpers/folder';
import { rawGit } from '../helpers/sandbox';

describe('a public history that already holds secrets', () => {
  it('stays closed until the user has dealt with them', async () => {
    const folder = await createClean();
    await folder.commit('Oops', '.env');
    await folder.git('push', '-q', 'github', 'main');
    await folder.git('rm', '-q', '--cached', '.env');
    await folder.git('commit', '-q', '-m', 'Remove');

    const analysis = await folder.analyze();
    // Already online: moving .git aside would not help.
    expect(analysis.situation).toBe('clean');
    expect(analysis.exposedFindings.length).toBeGreaterThan(0);
    expect(describeSetup(analysis, folder.choices).notices).toEqual(['change-exposed-keys']);

    const { record, exposed } = await addProject(analysis, folder.choices, folder.context);
    expect(record.hold).toBe('history-exposed');
    expect(exposed.length).toBeGreaterThan(0);
    const blocked = await rawGit(folder.project, 'push', 'github', 'main');
    expect(blocked.code).not.toBe(0);
    expect(blocked.stderr).toContain('Change the keys');

    await acknowledgeExposure(record.id, folder.context);
    expect((await rawGit(folder.project, 'push', 'github', 'main')).code).toBe(0);
  });
});
