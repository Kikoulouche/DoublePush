/** How a Git command proves who it is. It holds no secret: only where to ask for it. */
export interface GitAuth {
  /** Options placed before the Git command. */
  prefix: readonly string[];
  env: Readonly<Record<string, string>>;
}

/** Leaves it to the user's own settings: SSH keys, or their credential helper. */
export const OWN_AUTH: GitAuth = { prefix: [], env: {} };

/** Applied to every exchange with a server, whatever the user's settings say. */
export const NETWORK_OPTIONS: readonly string[] = [
  '-c',
  'http.sslVerify=true',
  // Gives up on a connection that stays silent, without limiting the size of a push.
  '-c',
  'http.lowSpeedLimit=1',
  '-c',
  'http.lowSpeedTime=60',
];

export const ASK_ADDRESS = 'DOUBLEPUSH_ASK_ADDRESS';
export const ASK_KEY = 'DOUBLEPUSH_ASK_KEY';
export const ASK_HELPER = 'DOUBLEPUSH_ASK_HELPER';

/** Only our helper answers: neither another one, nor a window, nor a stored password. */
export const helperOptions = (command: string): string[] => [
  '-c',
  'credential.helper=',
  '-c',
  `credential.helper=!${command}`,
  '-c',
  'credential.useHttpPath=true',
];

/** In a hook started by our own push, the same answers are still available. */
export function inheritedAuth(env: NodeJS.ProcessEnv = process.env): GitAuth {
  const address = env[ASK_ADDRESS];
  const key = env[ASK_KEY];
  const helper = env[ASK_HELPER];
  if (address === undefined || key === undefined || helper === undefined) return OWN_AUTH;
  return {
    prefix: helperOptions(helper),
    env: { [ASK_ADDRESS]: address, [ASK_KEY]: key, [ASK_HELPER]: helper },
  };
}
