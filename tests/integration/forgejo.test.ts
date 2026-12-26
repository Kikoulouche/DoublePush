import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, onTestFinished } from 'vitest';
import { assertPrivate } from '../../src/core/security/visibility';
import { ForgejoProvider } from '../../src/services/forgejo';

async function fakeServer(listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const repository = { owner: 'me', name: 'app' };

async function visibility(status: number, body: unknown, headers = {}): Promise<string> {
  const url = await fakeServer((_, response) => {
    response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    response.end(JSON.stringify(body));
  });
  const provider = new ForgejoProvider({ url, token: 'fake', allowInsecure: true });
  return provider.readVisibility(repository);
}

describe('the visibility of a Forgejo repository', () => {
  it('is what the server says', async () => {
    expect(await visibility(200, { full_name: 'me/app', private: true })).toBe('private');
    expect(await visibility(200, { full_name: 'me/app', private: false })).toBe('public');
  });

  it('is unknown in case of doubt', async () => {
    expect(await visibility(404, {})).toBe('unknown');
    expect(await visibility(200, { full_name: 'me/app' })).toBe('unknown');
    expect(await visibility(200, { full_name: 'me/app', private: 'true' })).toBe('unknown');
    expect(await visibility(200, { full_name: 'me/other', private: true })).toBe('unknown');
    await expect(visibility(301, {}, { Location: '/elsewhere' })).rejects.toThrow();
  });

  it('blocks when the server does not answer', async () => {
    const provider = new ForgejoProvider({
      url: 'http://127.0.0.1:1',
      token: 'fake',
      allowInsecure: true,
    });
    await expect(assertPrivate(() => provider.readVisibility(repository))).rejects.toMatchObject({
      code: 'not-private',
    });
  });

  it('sends the token in a header, over HTTPS unless agreed otherwise', async () => {
    let seen: { url?: string | undefined; token?: string | undefined } = {};
    const url = await fakeServer((request, response) => {
      seen = { url: request.url, token: request.headers.authorization };
      response.end(JSON.stringify({ full_name: 'me/app', private: true }));
    });
    expect(() => new ForgejoProvider({ url, token: 'fake' })).toThrow();
    await new ForgejoProvider({ url, token: 'fake', allowInsecure: true }).readVisibility(
      repository,
    );
    expect(seen).toEqual({ url: '/api/v1/repos/me/app', token: 'token fake' });
  });
});
