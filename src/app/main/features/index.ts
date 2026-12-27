import { aiHandlers } from './ai';
import { databaseHandlers } from './database';
import { fileHandlers } from './files';
import type { Host } from './host';
import { updateHandlers } from './updates';
import { versionHandlers } from './versions';

/** A new function of the application is one more file here, and one more line. */
const all = (host: Host) => ({
  ...fileHandlers(host),
  ...aiHandlers(host),
  ...databaseHandlers(host),
  ...versionHandlers(host),
  ...updateHandlers(host),
});

export type FeatureMethod = keyof ReturnType<typeof all>;
export const featureHandlers: (host: Host) => ReturnType<typeof all> = all;
