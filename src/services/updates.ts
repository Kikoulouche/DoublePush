import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { z } from 'zod';
import { DoublePushError } from '../core/errors';
import { compareVersions, formatVersion, parseVersion } from '../core/release/semver';
import { authorities, JsonClient } from './http';

/** Where the versions of DoublePush are. Set when it is built, and never by the user. */
export interface UpdateSource {
  api: string;
  files: string;
  /** Hosts a download may be redirected to. */
  hosts: RegExp;
  allowInsecure: boolean;
}

export const REPOSITORY = 'Kikoulouche/DoublePush';
export const RELEASES_PAGE = `https://github.com/${REPOSITORY}/releases`;

export const GITHUB_SOURCE: UpdateSource = {
  api: `https://api.github.com/repos/${REPOSITORY}`,
  files: `${RELEASES_PAGE}/download`,
  hosts: /^(github\.com|[a-z0-9-]+\.githubusercontent\.com)$/,
  allowInsecure: false,
};

/** For the tests: a server of this machine. */
export const localSource = (origin: string): UpdateSource => ({
  api: origin,
  files: `${origin}/download`,
  hosts: /^127\.0\.0\.1$/,
  allowInsecure: true,
});

const releasesSchema = z.array(
  z.object({
    tag_name: z.string(),
    draft: z.boolean(),
    prerelease: z.boolean(),
    body: z.string().nullish(),
    assets: z.array(
      z.object({
        name: z.string(),
        size: z.number().int().nonnegative(),
        /** Computed by GitHub when the file is received. */
        digest: z.string().nullish(),
      }),
    ),
  }),
);

const MAXIMUM_NOTES = 20_000;
/** Far above any version of DoublePush. */
export const MAXIMUM_DOWNLOAD = 1024 * 1024 * 1024;

export const updateFileSchema = z.strictObject({
  url: z.string(),
  size: z.number().int().positive().max(MAXIMUM_DOWNLOAD),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type UpdateFile = z.infer<typeof updateFileSchema>;

export const updateSchema = z.strictObject({
  version: z.string().refine((text) => parseVersion(text)?.prefix === ''),
  notes: z.string(),
  /** null: this version has no file for this system, or nothing to check it with. */
  file: updateFileSchema.nullable(),
});
export type Update = z.infer<typeof updateSchema>;

/** The name each kind of installation looks for. The packages are built with these names. */
export const updateFileName = (kind: 'nsis' | 'appimage', version: string): string =>
  kind === 'nsis' ? `DoublePush-${version}-x64-setup.exe` : `DoublePush-${version}-x86_64.AppImage`;

/** The newest version above this one. null: there is none. Never an older one. */
export async function findUpdate(
  source: UpdateSource,
  wanted: { current: string; beta: boolean; fileName?: (version: string) => string },
): Promise<Update | null> {
  const client = new JsonClient({
    url: source.api,
    allowInsecure: source.allowInsecure,
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' },
  });
  const response = await client.request('GET', '/releases?per_page=50');
  // Nothing was ever published there.
  if (response.status === 404) return null;
  if (response.status !== 200) throw client.failure(response);
  const parsed = releasesSchema.safeParse(response.body);
  if (!parsed.success) throw new DoublePushError('server-error', 'Unexpected answer.');
  const current = parseVersion(wanted.current);
  if (!current) throw new DoublePushError('invalid-input', 'This copy has no valid version.');
  const [newest] = parsed.data
    .flatMap((release) => {
      const version = parseVersion(release.tag_name);
      if (!version || release.draft) return [];
      if ((release.prerelease || version.prerelease !== '') && !wanted.beta) return [];
      return compareVersions(version, current) > 0 ? [{ release, version }] : [];
    })
    .sort((a, b) => compareVersions(b.version, a.version));
  if (!newest) return null;
  const { release } = newest;
  const version = formatVersion({ ...newest.version, prefix: '' });
  const name = wanted.fileName?.(version);
  const asset = release.assets.find((item) => item.name === name);
  const file = updateFileSchema.safeParse({
    url: `${source.files}/${encodeURIComponent(release.tag_name)}/${encodeURIComponent(name ?? '')}`,
    size: asset?.size,
    sha256: /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? '')?.[1],
  });
  return {
    version,
    notes: (release.body ?? '').slice(0, MAXIMUM_NOTES),
    file: file.success ? file.data : null,
  };
}

/** Opens the address, and follows the redirections that stay where they should. */
function fetchFile(
  source: UpdateSource,
  address: string,
  signal: AbortSignal,
  left = 5,
): Promise<http.IncomingMessage> {
  const url = new URL(address);
  const secure = url.protocol === 'https:';
  if (!(secure || (source.allowInsecure && url.protocol === 'http:')))
    throw new DoublePushError('insecure-url', 'HTTPS is required.');
  if (!source.hosts.test(url.hostname))
    throw new DoublePushError('server-error', `Unexpected server: ${url.hostname}`);
  return new Promise((resolve, reject) => {
    const request = (secure ? https : http).get(
      url,
      {
        headers: { 'User-Agent': 'DoublePush', Accept: 'application/octet-stream' },
        signal,
        ...(secure ? { ca: authorities() } : {}),
      },
      (response) => {
        const { statusCode = 0, headers } = response;
        if (statusCode === 200) {
          resolve(response);
          return;
        }
        response.resume();
        if (statusCode >= 300 && statusCode < 400 && headers.location !== undefined && left > 0)
          Promise.resolve(new URL(headers.location, url).href)
            .then((next) => fetchFile(source, next, signal, left - 1))
            .then(resolve, reject);
        else reject(new DoublePushError('server-error', String(statusCode)));
      },
    );
    // Nothing comes any more, although the connection is still open.
    request.setTimeout(60_000, () => request.destroy(new Error('The server is silent.')));
    request.on('error', reject);
  });
}

/** Writes the file, and checks each byte of it. What does not match is an error. */
export async function downloadUpdate(
  source: UpdateSource,
  file: UpdateFile,
  target: string,
  options: { signal: AbortSignal; onProgress?: (part: number) => void },
): Promise<void> {
  const { signal, onProgress } = options;
  const corrupt = (): never => {
    throw new DoublePushError('update-corrupt', 'The file received is not the one published.');
  };
  try {
    const response = await fetchFile(source, file.url, signal);
    const handle = await open(target, 'wx', 0o600);
    try {
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of response as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > file.size) corrupt();
        hash.update(chunk);
        await handle.writeFile(chunk);
        onProgress?.(size / file.size);
      }
      if (size !== file.size || hash.digest('hex') !== file.sha256) corrupt();
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (signal.aborted) throw new DoublePushError('aborted', 'The operation was cancelled.');
    if (error instanceof DoublePushError) throw error;
    if (
      error instanceof Error &&
      'code' in error &&
      /^E(NOSPC|ACCES|ROFS|DQUOT)$/.test(String(error.code))
    )
      throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new DoublePushError('server-unreachable', message.slice(0, 500));
  }
}
