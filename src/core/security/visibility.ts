import { DoublePushError } from '../errors';

export type Visibility = 'private' | 'public' | 'unknown';

/** Asks the server itself. Never a value remembered from last time. */
export type VisibilityCheck = () => Promise<Visibility>;

/** Barrier 7: only a clear "private" lets the complete repository leave the machine. */
export async function assertPrivate(check: VisibilityCheck): Promise<void> {
  let visibility: Visibility;
  try {
    visibility = await check();
  } catch (error) {
    // Blocks just as much, but tells the user what to repair.
    if (error instanceof DoublePushError) throw error;
    throw new DoublePushError('not-private', 'The visibility could not be verified.', {
      cause: error,
    });
  }
  if (visibility !== 'private')
    throw new DoublePushError(
      'not-private',
      visibility === 'public'
        ? 'This repository is no longer private.'
        : 'The visibility could not be verified.',
    );
}
