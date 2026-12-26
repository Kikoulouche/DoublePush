import { proposeEnvExamples, writeEnvExample } from '../../../core/projects/envExample';
import { commitFiles, fileVersions, restoreFile } from '../../../core/projects/versions';
import type { Handlers, Host } from './host';

/** The .env.example files, and the files brought back from an older version. */
export const fileHandlers = (
  host: Host,
): Pick<
  Handlers,
  | 'project.envExamples'
  | 'project.writeEnvExample'
  | 'project.commitFiles'
  | 'project.fileVersions'
  | 'project.restoreFile'
> => ({
  'project.envExamples': async ({ id }) => proposeEnvExamples((await host.record(id)).root),
  'project.writeEnvExample': ({ id, path, content }) =>
    host.exclusive(id, async () => {
      const { root, name } = await host.record(id);
      await host.journaled('write-example', name, () => writeEnvExample(root, { path, content }));
      return proposeEnvExamples(root);
    }),
  'project.commitFiles': ({ id, commit }) =>
    host.exclusive(id, async () => commitFiles(await host.open(id), commit)),
  'project.fileVersions': ({ id, path }) =>
    host.exclusive(id, async () => fileVersions(await host.open(id), path)),
  'project.restoreFile': ({ id, path, commit }) =>
    host.exclusive(id, async () => {
      const project = await host.open(id);
      return host.journaled('restore-file', project.record.name, () =>
        restoreFile(project, { path, commit }),
      );
    }),
});
