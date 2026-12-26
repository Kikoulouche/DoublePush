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
  | 'folder-busy'
  | 'repository-busy'
  | 'server-unreachable'
  | 'authentication-failed'
  | 'missing-permission'
  | 'repository-missing'
  | 'name-taken'
  | 'push-rejected'
  | 'certificate-refused'
  | 'server-error'
  | 'identity-missing'
  | 'folder-missing'
  | 'folder-not-empty'
  | 'unsafe-content'
  | 'conflict-unresolved'
  | 'nothing-to-recover'
  | 'command-failed'
  | 'values-locked'
  | 'program-missing'
  | 'invalid-file'
  | 'file-in-the-way'
  | 'database-failed'
  | 'database-too-large'
  | 'ai-unreachable'
  | 'ai-model-missing'
  | 'ai-remote'
  | 'ai-nothing'
  | 'ai-failed'
  | 'tag-exists'
  | 'release-unsent'
  | 'release-exists';

/** An error the interface can translate: the code is stable, the message is for developers. */
export class DoublePushError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DoublePushError';
    this.code = code;
  }
}
