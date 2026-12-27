import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished } from 'vitest';
import { localSource, type UpdateSource } from '../../src/services/updates';

export interface Published {
  version: string;
  notes?: string;
  prerelease?: boolean;
  draft?: boolean;
  files?: Record<string, Buffer>;
  /** What the service says of its files, when it is not the truth. */
  digest?: string | null;
}

export interface UpdateServer {
  source: UpdateSource;
  origin: string;
  releases: Published[];
  /** Addresses that were asked for. */
  asked: string[];
  /** Changes how a file is sent. */
  send: ((response: http.ServerResponse, content: Buffer) => void) | undefined;
  /** Where the address of a file leads first, as GitHub does. */
  redirect: string | undefined;
}

/** What GitHub answers about the versions of a repository. */
export async function startUpdateServer(port = 0): Promise<UpdateServer> {
  const world: UpdateServer = {
    source: localSource('http://127.0.0.1'),
    origin: '',
    releases: [],
    asked: [],
    send: undefined,
    redirect: undefined,
  };
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', world.origin);
    world.asked.push(pathname);
    if (pathname === '/releases') {
      const body = world.releases.map((release) => ({
        tag_name: `v${release.version}`,
        draft: release.draft ?? false,
        prerelease: release.prerelease ?? false,
        body: release.notes ?? '',
        assets: Object.entries(release.files ?? {}).map(([name, content]) => ({
          name,
          size: content.length,
          digest:
            release.digest === undefined
              ? `sha256:${createHash('sha256').update(content).digest('hex')}`
              : release.digest,
        })),
      }));
      response.setHeader('Content-Type', 'application/json').end(JSON.stringify(body));
      return;
    }
    const [, folder, tag, name = ''] = pathname.split('/');
    const content = world.releases.find(({ version }) => `v${version}` === tag)?.files?.[
      decodeURIComponent(name)
    ];
    if (!content || (folder !== 'download' && folder !== 'store')) {
      response.writeHead(404).end();
      return;
    }
    if (folder === 'download') {
      const location = world.redirect ?? pathname.replace('/download/', '/store/');
      response.writeHead(302, { Location: location }).end();
    } else if (world.send) world.send(response, content);
    else response.setHeader('Content-Length', content.length).end(content);
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  world.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  world.source = localSource(world.origin);
  return world;
}
