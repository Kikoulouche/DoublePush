/** What the checker must print. An empty or unexpected answer blocks the push. */
export const ALLOW = 'doublepush:allow:v1';

export const HOOK_MARK = '# DoublePush guard';

/** The program that runs the check: node in development, the application once packaged. */
export interface HookRunner {
  command: string;
  args: readonly string[];
}

export const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * The pre-push hook of the public repository. It blocks unless the checker says otherwise, so a
 * missing, crashing or silent checker blocks too.
 */
export function publicHook(runner: HookRunner, contextFile: string, previous: string): string {
  const command = [runner.command, ...runner.args, contextFile].map(shellQuote).join(' ');
  return `#!/bin/sh
${HOOK_MARK}: checks that nothing private is being published.
block() {
  echo 'DoublePush: push blocked, nothing was sent. / Envoi bloqué, rien n'\\''est parti.' >&2
  exit 1
}
refs=$(cat) || block
feed() { [ -z "$refs" ] || printf '%s\\n' "$refs"; }

# Git for Windows would otherwise rewrite arguments that look like Unix paths.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
if [ -n "$refs" ]; then # otherwise Git has nothing to send
  # On Windows, Electron writes an empty line of its own first.
  # The address may hold a token, and Electron refuses it as an argument: it goes with the rest.
  verdict=$({ printf '%s\\n' "$2"; feed; } | ${command} | tr -d '\\r\\n')
  [ "$verdict" = '${ALLOW}' ] || block
fi
unset MSYS_NO_PATHCONV MSYS2_ARG_CONV_EXCL

previous=${previous}
if [ -x "$previous" ]; then
  feed | "$previous" "$@"
  exit $?
fi
exit 0
`;
}

/** Hands over to a hook that was there before DoublePush. */
export function relayHook(previous: string): string {
  return `#!/bin/sh
${HOOK_MARK}: relays to the hook that was already configured.
previous=${previous}
[ -x "$previous" ] || exit 0
exec "$previous" "$@"
`;
}

/** The pre-push hook of the complete repository: one destination, and no other. */
export function completeHook(privateUrl: string): string {
  return `#!/bin/sh
${HOOK_MARK}: this repository contains private files.
[ "$2" = ${shellQuote(privateUrl)} ] && exit 0
echo 'DoublePush: this repository can only be sent to its private server.' >&2
echo 'DoublePush : ce dépôt ne peut partir que vers son serveur privé.' >&2
exit 1
`;
}
