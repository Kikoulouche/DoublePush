import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { onTestFinished } from 'vitest';
import { okGit } from './sandbox';

const OWNER = 'me';

/** A hosting service on this machine: its API, and real Git over HTTP, with a password. */
export interface Forge {
  url: string;
  token: string;
  /** Changes what the API says of a repository. */
  setPrivate(name: string, value: boolean): void;
  /** Without a name: the first repository created. */
  folder(name?: string): string;
  repositoryUrl(name?: string): string;
  create(name: string, isPrivate: boolean): Promise<void>;
  /** The versions published on the service, drafts included. */
  releases: FakeRelease[];
  /** Every request received: method, path, status. */
  requests: string[];
  scopes: string | undefined;
  /** While true, connections are cut. */
  down: boolean;
}

export interface FakeRelease {
  id: number;
  tag_name: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  html_url: string;
  assets: { name: string; size: number; content: string }[];
}

const readBody = async (request: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

/** Runs "git http-backend", the CGI program that comes with Git. */
async function serveGit(
  root: string,
  request: IncomingMessage,
  url: URL,
  user: string,
): Promise<{ status: number; headers: OutgoingHttpHeaders; body: Buffer }> {
  const child = spawn('git', ['http-backend'], {
    env: {
      ...process.env,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      REQUEST_METHOD: request.method ?? '',
      PATH_INFO: decodeURIComponent(url.pathname),
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: request.headers['content-type'] ?? '',
      HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '',
      GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
      ...(user === '' ? {} : { REMOTE_USER: user }),
    },
  });
  child.stdin.on('error', () => undefined);
  child.stdin.end(await readBody(request));
  const chunks: Buffer[] = [];
  for await (const chunk of child.stdout) chunks.push(chunk as Buffer);
  const output = Buffer.concat(chunks);
  const end = output.indexOf('\r\n\r\n');
  const headers: OutgoingHttpHeaders = {};
  let status = 200;
  for (const line of output.toString('latin1', 0, end).split('\r\n')) {
    const at = line.indexOf(': ');
    if (line.startsWith('Status: ')) status = Number(line.slice(8, 11));
    else headers[line.slice(0, at)] = line.slice(at + 2);
  }
  return { status, headers, body: output.subarray(end + 4) };
}

export async function startForge(
  directory: string,
  kind: 'forgejo' | 'forgejo-public' | 'github',
  tls?: { key: string; cert: string },
): Promise<Forge> {
  const root = path.join(directory, kind);
  await mkdir(path.join(root, OWNER), { recursive: true });
  const repositories = new Map<string, boolean>();
  const api = kind === 'github' ? '/api' : '/api/v1';
  const token = [kind, 'fake', 'token', '0123456789abcdef'].join('-');

  const first = (): string => [...repositories.keys()][0] ?? '';

  const describe = (name: string): object => ({
    name,
    full_name: `${OWNER}/${name}`,
    owner: { login: OWNER },
    private: repositories.get(name),
    clone_url: forge.repositoryUrl(name),
    ssh_url: `git@127.0.0.1:${OWNER}/${name}.git`,
    size: 0,
    permissions: { push: true },
  });

  const answerApi = async (
    request: IncomingMessage,
    url: URL,
  ): Promise<{ status: number; body: unknown; headers?: OutgoingHttpHeaders }> => {
    const given = /^(?:token|Bearer) (.*)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
    // As Forgejo does.
    if (given !== token)
      return { status: 401, body: { message: `access token does not exist [sha: ${given}]` } };
    const location = url.pathname.slice(api.length);
    if (location === '/user')
      return {
        status: 200,
        body: { login: OWNER },
        headers: forge.scopes === undefined ? {} : { 'X-OAuth-Scopes': forge.scopes },
      };
    if (location === '/user/repos' && request.method === 'GET') {
      const names = url.searchParams.get('page') === '1' ? [...repositories.keys()] : [];
      return { status: 200, body: names.map(describe) };
    }
    if (location === '/user/repos') {
      const wanted = JSON.parse((await readBody(request)).toString()) as {
        name: string;
        private: boolean;
      };
      if (repositories.has(wanted.name))
        return kind !== 'github'
          ? { status: 409, body: { message: 'The repository with the same name already exists.' } }
          : { status: 422, body: { errors: [{ message: 'name already exists on this account' }] } };
      await forge.create(wanted.name, wanted.private);
      return { status: 201, body: describe(wanted.name) };
    }
    const release = new RegExp(`^/repos/${OWNER}/([^/]+)/releases(?:/(\\d+)(/assets)?)?$`).exec(
      location,
    );
    if (release) return answerRelease(request, url, release);
    const name = new RegExp(`^/repos/${OWNER}/([^/]+)$`).exec(location)?.[1] ?? '';
    if (repositories.has(name)) return { status: 200, body: describe(name) };
    return { status: 404, body: { message: 'Not Found' } };
  };

  /** The part that Forgejo and GitHub have in common, and how each one receives a file. */
  const answerRelease = async (
    request: IncomingMessage,
    url: URL,
    [, name = '', id, assets]: RegExpExecArray,
  ): Promise<{ status: number; body: unknown }> => {
    if (id === undefined && request.method === 'GET') return { status: 200, body: forge.releases };
    const body = await readBody(request);
    if (id === undefined) {
      const wanted = JSON.parse(body.toString()) as FakeRelease;
      const at = forge.releases.length + 1;
      const page = `${forge.url}/${OWNER}/${name}/releases/${at}`;
      const made = { ...wanted, id: at, html_url: page, assets: [] };
      forge.releases.unshift(made);
      return { status: 201, body: made };
    }
    const found = forge.releases.find((item) => item.id === Number(id));
    if (!found) return { status: 404, body: {} };
    if (assets === undefined) {
      Object.assign(found, JSON.parse(body.toString()));
      return { status: 200, body: found };
    }
    let content = body.toString('latin1');
    if (kind !== 'github') {
      const [, boundary = ''] = /boundary=(.*)$/.exec(request.headers['content-type'] ?? '') ?? [];
      const part = content.split(`--${boundary}`)[1] ?? '';
      if (!part.includes('name="attachment"')) return { status: 400, body: {} };
      content = part.slice(part.indexOf('\r\n\r\n') + 4, -2);
    }
    const asset = { name: url.searchParams.get('name') ?? '', size: content.length, content };
    found.assets.push(asset);
    return { status: 201, body: asset };
  };

  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    let status: number;
    let headers: OutgoingHttpHeaders = {};
    let body: string | Buffer;
    if (url.pathname.startsWith(`${api}/`)) {
      const result = await answerApi(request, url);
      ({ status } = result);
      headers = { 'Content-Type': 'application/json', ...result.headers };
      body = JSON.stringify(result.body);
    } else {
      const basic = /^Basic (.*)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
      const [user = '', password = ''] = Buffer.from(basic, 'base64').toString().split(':');
      const name = /^\/me\/([^/]+?)\.git\//.exec(url.pathname)?.[1] ?? '';
      const writing = `${url.pathname}${url.search}`.includes('git-receive-pack');
      const known = password === token && user === (kind === 'github' ? 'x-access-token' : OWNER);
      if (!known && (writing || repositories.get(name) !== false)) {
        status = 401;
        headers = { 'WWW-Authenticate': 'Basic realm="test"' };
        body = '';
      } else if (!repositories.has(name)) {
        status = 404;
        body = 'Not found.';
      } else ({ status, headers, body } = await serveGit(root, request, url, known ? user : ''));
    }
    forge.requests.push(`${request.method ?? ''} ${url.pathname}${url.search} ${status}`);
    response.writeHead(status, headers);
    response.end(body);
  };

  const listener = (request: IncomingMessage, response: ServerResponse): void => {
    if (forge.down) {
      request.socket.destroy();
      return;
    }
    answer(request, response).catch((error: unknown) => {
      response.writeHead(500);
      response.end(String(error));
    });
  };
  const server = tls ? createSecureServer(tls, listener) : createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `${tls ? 'https' : 'http'}://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const forge: Forge = {
    url,
    token,
    releases: [],
    requests: [],
    scopes: undefined,
    down: false,
    setPrivate: (name, value) => repositories.set(name, value),
    folder: (name = first()) => path.join(root, OWNER, `${name}.git`),
    repositoryUrl: (name = first()) => `${url}/${OWNER}/${name}.git`,
    create: async (name, isPrivate) => {
      await okGit(root, 'init', '-q', '--bare', '-b', 'main', forge.folder(name));
      repositories.set(name, isPrivate);
    },
  };
  return forge;
}
