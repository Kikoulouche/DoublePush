export type ErrorCode =
  | 'git-missing'
  | 'git-too-old'
  | 'git-failed'
  | 'git-forbidden'
  | 'aborted'
  | 'not-a-repository'
  | 'operation-in-progress'
  | 'detached-head'
  | 'locked'
  | 'invalid-input'
  | 'corrupt-store'
  | 'blocked'
  | 'wrong-destination'
  | 'repositories-linked'
  | 'not-private'
  | 'insecure-url'
  | 'not-fast-forward'
  | 'check-failed'
  | 'unsupported-project'
  | 'already-added'
  | 'project-changed'
  | 'public-diverged'
  | 'public-branch-missing'
  | 'copy-failed'
  | 'disk-full'
  | 'folder-busy';

/** An error the interface can translate: the code is stable, the message is for developers. */
export class DoublePushError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DoublePushError';
    this.code = code;
  }
}
