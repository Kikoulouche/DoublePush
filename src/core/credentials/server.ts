import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { shellQuote, type HookRunner } from '../security/hookScript';
import {
  ASK_ADDRESS,
  ASK_HELPER,
  ASK_KEY,
  helperCommand,
  helperOptions,
  OWN_AUTH,
  type GitAuth,
} from './auth';
import { parseCredential } from './protocol';

export interface Credentials {
  /** The repository they are for. They are given to no other one. */
  url: string;
  username: string;
  token: string;
  /** File holding the certificate of an internal authority. */
  authorityFile?: string | undefined;
}

/**
 * Trusts one more authority. The verification itself always stays on. On Windows, Git usually
 * relies on the one of the system, which cannot open a file whose path has an accent.
 */
const authorityOptions = (file: string | undefined): string[] =>
  file === undefined
    ? []
    : [
        ...(process.platform === 'win32' ? ['-c', 'http.sslBackend=openssl'] : []),
        '-c',
        `http.sslCAInfo=${file}`,
        // For a Git that has no other one than the one of the system.
        '-c',
        'http.schannelUseSSLCAInfo=true',
      ];

const MAXIMUM_REQUEST = 16 * 1024;
const withoutGit = (location: string): string =>
  location.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');

/** Same protocol, same host, same port, same repository. */
function isFor(request: Map<string, string>, url: URL): boolean {
  return (
    `${request.get('protocol') ?? ''}:` === url.protocol &&
    request.get('host') === url.host &&
    withoutGit(request.get('path') ?? '') === withoutGit(decodeURIComponent(url.pathname))
  );
}

const sameKey = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Lets Git obtain a token during one operation, through a local socket. The token is never in an
 * argument, an environment variable, an address or a file.
 */
export async function withCredentials<T>(
  credentials: Credentials | undefined,
  helper: HookRunner,
  operation: (auth: GitAuth) => Promise<T>,
): Promise<T> {
  // SSH has its own keys.
  if (!credentials || !/^https?:\/\//i.test(credentials.url)) return operation(OWN_AUTH);
  const target = new URL(credentials.url);
  const key = randomBytes(32).toString('hex');

  // Short, because the path of a Unix socket is limited to about 100 characters.
  const folder =
    process.platform === 'win32' ? undefined : await mkdtemp(path.join(os.tmpdir(), 'dp-'));
  if (folder !== undefined) await chmod(folder, 0o700);
  const address =
    folder === undefined
      ? `\\\\.\\pipe\\doublepush-${randomBytes(16).toString('hex')}`
      : path.join(folder, 's');

  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(10_000, () => socket.destroy());
    let received = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      received += chunk;
      if (received.length > MAXIMUM_REQUEST) socket.destroy();
      const end = received.indexOf('\n\n');
      if (end === -1) return;
      const request = parseCredential(received.slice(0, end));
      const allowed = sameKey(request.get('key') ?? '', key) && isFor(request, target);
      const { username, token } = credentials;
      socket.end(allowed ? `username=${username}\npassword=${token}\n` : '');
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(address, resolve);
    });
    const command = helperCommand([helper.command, ...helper.args].map(shellQuote).join(' '));
    return await operation({
      prefix: [...helperOptions(command), ...authorityOptions(credentials.authorityFile)],
      env: { [ASK_ADDRESS]: address, [ASK_KEY]: key, [ASK_HELPER]: command },
    });
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    if (folder !== undefined) await rm(folder, { recursive: true, force: true });
  }
}
