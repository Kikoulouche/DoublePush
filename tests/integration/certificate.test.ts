import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { withCredentials } from '../../src/core/credentials/server';
import { listServer } from '../../src/core/git/remote';
import { startForge } from '../helpers/forge';
import { createFolder } from '../helpers/folder';
import { createAccounts, credentialHelper } from '../helpers/world';

function createCertificate(folder: string): boolean {
  const args =
    'req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=test -addext subjectAltName=IP:127.0.0.1 -keyout key.pem -out cert.pem';
  try {
    execFileSync('openssl', args.split(' '), { cwd: folder, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

it('accepts an internal authority once added, and never skips the verification', async (test) => {
  const folder = await createFolder();
  if (!createCertificate(folder.directory)) test.skip('openssl is not installed');
  const read = (name: string): Promise<string> =>
    readFile(path.join(folder.directory, name), 'utf8');
  const cert = await read('cert.pem');
  const forge = await startForge(folder.directory, 'forgejo', { key: await read('key.pem'), cert });
  await forge.create('shop', true);
  const accounts = createAccounts(folder, undefined);
  const account = { kind: 'forgejo', url: forge.url, token: forge.token } as const;
  const refused = { code: 'certificate-refused' };
  await expect(accounts.add(account)).rejects.toMatchObject(refused);

  const added = await accounts.add({ ...account, authority: cert });
  const url = forge.repositoryUrl();
  const access = await accounts.publicAccess(added.account.id, url, credentialHelper);
  const list = (authorityFile: string | undefined): Promise<unknown> =>
    withCredentials({ ...access, url, authorityFile }, credentialHelper, (auth) =>
      listServer(url, { cwd: folder.directory, auth }),
    );
  expect(await list(access.authorityFile)).toEqual([]);
  // Even when the settings of the user turn it off.
  await folder.git('config', '--global', 'http.sslVerify', 'false');
  try {
    await expect(list(undefined)).rejects.toMatchObject(refused);
  } finally {
    await folder.git('config', '--global', '--unset', 'http.sslVerify');
  }
});
