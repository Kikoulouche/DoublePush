import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished } from 'vitest';

/** An Ollama that remembers all it was given. */
export interface FakeOllama {
  url: string;
  /** The whole text of every request, headers included. */
  received: string[];
  answer: string;
  /** Never answers while it is true. */
  slow: boolean;
}

export async function startOllama(): Promise<FakeOllama> {
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => {
      const headers = JSON.stringify(request.headers);
      fake.received.push(`${request.method ?? ''} ${request.url ?? ''}\n${headers}\n${body}`);
      if (fake.slow && request.method === 'POST') return;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      const models = [{ name: 'small:1b' }, { name: 'large:7b' }];
      const message = { role: 'assistant', content: fake.answer };
      response.end(JSON.stringify(request.url === '/api/tags' ? { models } : { message }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const fake: FakeOllama = { url, received: [], answer: 'Add a cart', slow: false };
  return fake;
}
