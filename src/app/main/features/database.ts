import type { DatabaseConfig } from '../../../core/database/config';
import { findDatabases } from '../../../core/database/env';
import {
  exportDatabase,
  listExports,
  listTables,
  restoreDatabase,
  type DatabaseAccess,
} from '../../../core/database/export';
import { listContainers } from '../../../core/database/tools';
import { DoublePushError } from '../../../core/errors';
import type { Project } from '../../../core/projects/project';
import type { DatabaseView } from '../../shared/contract';
import type { Handlers, Host } from './host';

/** Next to the tokens in the keyring, under a name no account can have. */
const secretOf = (id: string): string => `base-${id}`;

export const forgetDatabase = (host: Pick<Host, 'secrets'>, id: string): Promise<void> =>
  host.secrets.delete(secretOf(id));

async function accessOf(host: Host, id: string): Promise<DatabaseAccess | undefined> {
  const config = (await host.settings.read()).databases[id];
  return config && { config, stored: await host.secrets.get(secretOf(id)) };
}

/** Before a send, when the project asks for it. */
export async function exportBeforeSend(
  host: Host,
  project: Project,
  signal: AbortSignal,
): Promise<void> {
  const access = await accessOf(host, project.record.id);
  if (access) await exportDatabase(project, access, signal);
}

export function databaseHandlers(
  host: Host,
): Pick<
  Handlers,
  | 'database.containers'
  | 'project.databaseFromEnv'
  | 'project.database'
  | 'project.databaseView'
  | 'project.databaseTables'
  | 'project.databaseExport'
  | 'project.databaseRestore'
> {
  const view = async (id: string): Promise<DatabaseView> => ({
    config: (await host.settings.read()).databases[id] ?? null,
    hasPassword: (await host.secrets.get(secretOf(id))) !== undefined,
    exports: await listExports((await host.record(id)).root),
  });
  const wanted = async (id: string): Promise<DatabaseAccess> => {
    const access = await accessOf(host, id);
    if (!access) throw new DoublePushError('invalid-input', 'No database was configured.');
    return access;
  };
  const save = async (id: string, config: DatabaseConfig | null): Promise<void> => {
    await host.settings.change((settings) => {
      const others = Object.entries(settings.databases).filter(([key]) => key !== id);
      const own: [string, DatabaseConfig][] = config ? [[id, config]] : [];
      return { ...settings, databases: Object.fromEntries([...others, ...own]) };
    });
  };

  return {
    'database.containers': () => listContainers(),
    'project.databaseFromEnv': async ({ id }) => findDatabases((await host.record(id)).root),
    'project.databaseView': ({ id }) => view(id),
    'project.database': async ({ id, config, password }) => {
      await host.record(id);
      if (config?.password.from !== 'stored') await forgetDatabase(host, id);
      else if (password !== null) await host.secrets.set(secretOf(id), password);
      await save(id, config);
      return view(id);
    },
    'project.databaseTables': ({ id }) =>
      host.lasting(id, async (signal) => listTables(await host.open(id), await wanted(id), signal)),
    'project.databaseExport': ({ id }) =>
      host.lasting(id, async (signal) => {
        const project = await host.open(id);
        const access = await wanted(id);
        await host.journaled('export-database', project.record.name, () =>
          exportDatabase(project, access, signal),
        );
        return view(id);
      }),
    'project.databaseRestore': ({ id, file, confirmed }) =>
      host.lasting(id, async (signal) => {
        const project = await host.open(id);
        const access = await wanted(id);
        return host.journaled('restore-database', project.record.name, () =>
          restoreDatabase(project, access, { file, confirmed }, signal),
        );
      }),
  };
}
