import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { DoublePushError } from '../core/errors';
import { MASK } from '../core/redact';

export interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

const MAXIMUM_ANSWER = 20 * 1024 * 1024;

/**
 * A minimal JSON client. Redirections are not followed: a renamed repository answers with one,
 * and the answer would then be about another repository.
 */
export class JsonClient {
  private readonly base: URL;
  private readonly token: string | undefined;
  private readonly headers: Record<string, string>;
  private readonly authority: string | undefined;

  constructor(options: {
    url: string;
    /** None for a program that asks for nothing, such as Ollama. */
    token?: string;
    /** The value of the Authorization header, before the token. */
    scheme?: 'token' | 'Bearer';
    headers?: Record<string, string>;
    /** Certificate of an internal authority (PEM), added to the usual ones. */
    authority?: string | undefined;
    allowInsecure?: boolean | undefined;
  }) {
    if (!URL.canParse(options.url)) throw new DoublePushError('invalid-input', 'Invalid address.');
    this.base = new URL(options.url);
    if (this.base.username !== '' || this.base.password !== '')
      throw new DoublePushError('invalid-input', 'The address must not contain credentials.');
    if (
      this.base.protocol !== 'https:' &&
      !(this.base.protocol === 'http:' && options.allowInsecure)
    )
      throw new DoublePushError('insecure-url', 'HTTPS is required.');
    if (options.token !== undefined && !/^[\x21-\x7e]+$/.test(options.token))
      throw new DoublePushError('authentication-failed', 'The token is empty or invalid.');
    this.token = options.token;
    this.authority = options.authority;
    this.headers = {
      Accept: 'application/json',
      'User-Agent': 'DoublePush',
      ...options.headers,
      ...(options.token === undefined
        ? {}
        : { Authorization: `${options.scheme ?? 'Bearer'} ${options.token}` }),
    };
  }

  request(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
    options: { signal?: AbortSignal | undefined; seconds?: number } = {},
  ): Promise<HttpResponse> {
    const { signal, seconds = 30 } = options;
    const content = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    return this.send(method, path, { content, type: 'application/json', signal, seconds });
  }

  /** Sends the bytes of a file. */
  upload(
    path: string,
    file: { content: Buffer; type: string; signal?: AbortSignal | undefined },
  ): Promise<HttpResponse> {
    return this.send('POST', path, { ...file, seconds: 600 });
  }

  private send(
    method: string,
    path: string,
    options: {
      content: Buffer | undefined;
      type: string;
      signal?: AbortSignal | undefined;
      seconds: number;
    },
  ): Promise<HttpResponse> {
    const { content, type, signal, seconds } = options;
    const url = new URL(this.base.href.replace(/\/+$/, '') + path);
    const secure = url.protocol === 'https:';
    return new Promise((resolve, reject) => {
      const fail = (error: Error): void => {
        if (signal?.aborted) {
          reject(new DoublePushError('aborted', 'The operation was cancelled.'));
          return;
        }
        const refused =
          'code' in error && /CERT|SELF_SIGNED|UNABLE_TO_|ERR_TLS/.test(String(error.code));
        reject(
          new DoublePushError(
            refused ? 'certificate-refused' : 'server-unreachable',
            this.clean(error.message),
          ),
        );
      };
      const request = (secure ? https : http).request(
        url,
        {
          method,
          headers: {
            ...this.headers,
            ...(content === undefined
              ? {}
              : {
                  'Content-Type': type,
                  'Content-Length': content.length,
                }),
          },
          signal: AbortSignal.any([
            AbortSignal.timeout(seconds * 1000),
            ...(signal ? [signal] : []),
          ]),
          ...(secure ? { ca: this.authorities() } : {}),
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAXIMUM_ANSWER) request.destroy(new Error('The answer is too long.'));
            chunks.push(chunk);
          });
          response.on('error', fail);
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let parsed: unknown;
            try {
              parsed = text === '' ? undefined : JSON.parse(text);
            } catch {
              parsed = undefined; // an error page, for instance
            }
            resolve({ status: response.statusCode ?? 0, headers: response.headers, body: parsed });
          });
        },
      );
      request.on('error', fail);
      request.end(content);
    });
  }

  /** The usual authorities, those installed on this system, as Git does, and the one added. */
  private authorities(): string[] {
    const extra = this.authority === undefined ? [] : [this.authority];
    return [...tls.rootCertificates, ...tls.getCACertificates('system'), ...extra];
  }

  /** Forgejo repeats a refused token in its error message. */
  clean(text: string): string {
    return (this.token === undefined ? text : text.replaceAll(this.token, MASK)).slice(0, 500);
  }

  /** The error an unexpected answer stands for. */
  failure({ status, body }: HttpResponse): DoublePushError {
    const said =
      typeof body === 'object' && body !== null && 'message' in body ? String(body.message) : '';
    const message = `${status} ${this.clean(said)}`.trim();
    if (status === 401) return new DoublePushError('authentication-failed', message);
    if (status === 403) return new DoublePushError('missing-permission', message);
    if (status === 404) return new DoublePushError('repository-missing', message);
    if (status === 409) return new DoublePushError('name-taken', message);
    return new DoublePushError('server-error', message);
  }
}
