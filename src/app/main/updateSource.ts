import { GITHUB_SOURCE, localSource, type UpdateSource } from '../../services/updates';

/** Replaced when the application is built for the tests of the packages. Empty otherwise. */
declare const LOCAL_UPDATES: string;

export const UPDATE_SOURCE: UpdateSource =
  LOCAL_UPDATES === '' ? GITHUB_SOURCE : localSource(LOCAL_UPDATES);
