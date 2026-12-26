import type { Servers } from '../../src/core/sync/send';

/** For servers that are plain folders: no account, and the visibility is taken for granted. */
export const plainServers: Servers = {
  helper: { command: '', args: [] },
  visibility: () => Promise.resolve('private'),
};
