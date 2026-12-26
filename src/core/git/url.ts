import path from 'node:path';
import { DoublePushError } from '../errors';

const LOCAL_HOST = /^(localhost|127(\.\d+){3}|\[::1\])$/i;

/**
 * Validates the address of a server. Plain HTTP and folders need an explicit agreement.
 * Credentials are refused: they would end up in configuration files and in logs.
 */
export function assertServerUrl(url: string, options: { allowInsecure?: boolean } = {}): void {
  const invalid = (message: string): never => {
    throw new DoublePushError('invalid-input', message);
  };
  if (url === '' || url.startsWith('-') || /\p{Cc}/u.test(url)) invalid('Invalid server address.');
  // Only a folder may contain spaces.
  if (/\s/.test(url) && !isLocalPath(url)) invalid('Invalid server address.');

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return invalid('Invalid server address.');
    }
    if (parsed.password !== '') invalid('The address must not contain a password.');
    if (parsed.protocol === 'ssh:') return;
    if (parsed.username !== '') invalid('The address must not contain a user name or a token.');
    if (parsed.protocol === 'https:') return;
    if ((parsed.protocol === 'http:' || parsed.protocol === 'file:') && options.allowInsecure)
      return;
    throw new DoublePushError('insecure-url', 'HTTPS or SSH is required.');
  }
  if (url.includes('::')) invalid('Remote helpers are not supported.');
  if (!isLocalPath(url)) return; // user@host:path
  if (!options.allowInsecure)
    throw new DoublePushError('insecure-url', 'A local folder needs an explicit agreement.');
}

/** Whether another machine could use this address: neither a folder nor plain HTTP. */
export function isShareableUrl(url: string): boolean {
  try {
    assertServerUrl(url);
    return true;
  } catch {
    return false;
  }
}

function isLocalPath(url: string): boolean {
  if (/^[a-z]:[\\/]/i.test(url)) return true;
  const colon = url.indexOf(':');
  const slash = url.search(/[\\/]/);
  return colon === -1 || (slash !== -1 && slash < colon);
}

/**
 * The repository an address designates, whatever the protocol: host and path only.
 * Meant to detect that two addresses are the same place, so it errs on the side of "same".
 */
export function repositoryIdentity(url: string, base: string): string {
  const clean = (host: string, location: string): string =>
    `${host}/${location}`
      .toLowerCase()
      .replace(/[\\/]+/g, '/')
      .replace(/\/$/, '')
      .replace(/\.git$/, '');

  if (/^file:\/\//i.test(url)) return clean('', decodeURIComponent(new URL(url).pathname));
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && URL.canParse(url)) {
    const { hostname, pathname } = new URL(url);
    return clean(LOCAL_HOST.test(hostname) ? 'localhost' : hostname, pathname);
  }
  if (isLocalPath(url)) return clean('', path.resolve(base, url));
  const scp = /^(?:[^@/]+@)?([^:/]+):(.*)$/.exec(url);
  return clean(scp?.[1] ?? '', scp?.[2] ?? url);
}

/** The address without user name and password. SSH user names are part of the address. */
export function withoutCredentials(url: string): string {
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) return url;
  const parsed = new URL(url);
  if (parsed.username === '' && parsed.password === '') return url;
  parsed.username = '';
  parsed.password = '';
  return parsed.href;
}
