import path from 'node:path';
import { DoublePushError } from '../errors';

/** Where DoublePush keeps what belongs to one project, outside of the project itself. */
export interface ProjectStore {
  id: string;
  completeGitDir: string;
  directory: string;
  allowances: string;
  hookContext: string;
  lock: string;
  /** The project once added. Its presence means the setup went to its end. */
  record: string;
  /** The setup under way. Its presence at startup means it was interrupted. */
  journal: string;
  backups: string;
}

export function projectStore(dataDirectory: string, id: string): ProjectStore {
  // The identifier becomes a file name.
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id))
    throw new DoublePushError('invalid-input', 'Invalid project identifier.');
  const directory = path.join(dataDirectory, 'projets', id);
  return {
    id,
    directory,
    completeGitDir: path.join(dataDirectory, 'depots', `${id}.git`),
    allowances: path.join(directory, 'allowances.json'),
    hookContext: path.join(directory, 'hook.json'),
    lock: path.join(directory, 'operation.lock'),
    record: path.join(directory, 'project.json'),
    journal: path.join(directory, 'setup.json'),
    backups: path.join(dataDirectory, 'sauvegardes', id),
  };
}
