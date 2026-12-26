import { NETWORK_OPTIONS, OWN_AUTH, type GitAuth } from '../credentials/auth';
import { DoublePushError, type ErrorCode } from '../errors';
import { isOid, type RunGit } from './objects';
import { GitError, runGit } from './run';

const MEANINGS: readonly [RegExp, ErrorCode][] = [
  [/\((non-fast-forward|fetch first)\)/, 'not-fast-forward'],
  [/index\.lock|another git process seems to be running/i, 'repository-busy'],
  [
    /certificate|SSL peer|self.signed|unable to get local issuer|Host key verification failed/i,
    'certificate-refused',
  ],
  [
    /Authentication failed|could not read (Username|Password)|Permission denied \(|error: 401|invalid credentials/i,
    'authentication-failed',
  ],
  [/error: 403|Permission to .* denied|not allowed to push/i, 'missing-permission'],
  [
    /repository .*not found|does not appear to be a git repository|Repository not found|error: 404|Not found\.?$/im,
    'repository-missing',
  ],
  [
    /Could not resolve|Failed to connect|Connection (refused|timed out|reset)|Couldn't connect|Network is unreachable|No route to host|Operation too slow|error: 5\d\d|the remote end hung up|unable to access/i,
    'server-unreachable',
  ],
  [/\[remote rejected\]|pre-receive hook declined|GH\d{3}/, 'push-rejected'],
];

/** Turns what Git says about a server into something the interface can explain. */
export function explainRemoteError(error: unknown): unknown {
  if (!(error instanceof GitError)) return error;
  const code = MEANINGS.find(([expression]) => expression.test(error.stderr))?.[1];
  return code === undefined ? error : new DoublePushError(code, error.stderr, { cause: error });
}

/** Runs a command that talks to a server. */
export async function overNetwork(
  git: RunGit,
  args: readonly string[],
  options: Omit<NonNullable<Parameters<RunGit>[1]>, 'env'> & { auth?: GitAuth | undefined },
): ReturnType<RunGit> {
  const { auth = OWN_AUTH, ...rest } = options;
  try {
    return await git([...NETWORK_OPTIONS, ...auth.prefix, ...args], { ...rest, env: auth.env });
  } catch (error) {
    throw explainRemoteError(error);
  }
}

/** The branches and tags a server announces: [commit or tag, reference]. */
export async function listServer(
  url: string,
  options: { cwd: string; auth?: GitAuth | undefined; signal?: AbortSignal | undefined },
): Promise<[oid: string, name: string][]> {
  const { cwd, ...rest } = options;
  const git: RunGit = (args, more = {}) => runGit(args, { ...more, cwd });
  const { stdout } = await overNetwork(git, ['ls-remote', '--quiet', '--', url], rest);
  return stdout
    .toString('utf8')
    .split('\n')
    .map((line): [string, string] => {
      const [oid = '', name = ''] = line.split('\t');
      return [oid, name];
    })
    .filter(([oid]) => isOid(oid));
}

/**
 * Where a local branch stands compared with the server.
 * behind: the server has commits this machine lacks. diverged: both have commits of their own.
 */
export type Relation = 'same' | 'ahead' | 'behind' | 'diverged' | 'new';

export async function compare(
  git: RunGit,
  local: string | undefined,
  server: string | undefined,
): Promise<Relation> {
  if (server === undefined) return 'new';
  if (local === server) return 'same';
  if (local === undefined) return 'behind';
  const { stdout } = await git(['rev-list', '--left-right', '--count', `${local}...${server}`]);
  const [ours = 0, theirs = 0] = stdout.toString('utf8').trim().split(/\s+/).map(Number);
  if (theirs === 0) return 'ahead';
  return ours === 0 ? 'behind' : 'diverged';
}
