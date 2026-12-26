import http from 'node:http';
import https from 'node:https';

/**
 * Whether a repository can be read without any account, and is therefore public. Used when the
 * service cannot be asked. SSH always needs a key.
 */
export async function isReadableByAnyone(url: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(url)) return false;
  const target = `${url.replace(/\/+$/, '')}/info/refs?service=git-upload-pack`;
  return new Promise((resolve, reject) => {
    const request = (target.startsWith('https:') ? https : http).get(
      target,
      { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'git/2.0 (DoublePush)' } },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      },
    );
    request.on('error', reject);
  });
}
