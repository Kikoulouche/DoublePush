import { chmod, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exists } from '../../src/core/projects/copy';
import { createMachine, createPair, recoverOn, type Machine } from '../helpers/machines';
import { okGit } from '../helpers/sandbox';

const isWindows = process.platform === 'win32';

/**
 * What Git for Windows sets, and what its disk does: no execution bit, CRLF in public texts.
 * The real one is tested on Windows; this checks the rules that do not depend on it.
 */
async function likeWindows(machine: Machine): Promise<void> {
  await machine.git('config', 'core.autocrlf', 'true');
  await machine.git('config', 'core.filemode', 'false');
  await machine.reopen();
}

describe('from Linux to Windows and back', () => {
  it('changes neither line endings nor execution bits by itself', async () => {
    const { folder, first, second } = await createPair(async (folder) => {
      const write = (file: string, content: string): Promise<void> => folder.write(file, content);
      await write('run.sh', '#!/bin/sh\necho hi\n');
      await chmod(path.join(folder.project, 'run.sh'), 0o755);
      await write('.env.production', 'A=1\r\nB=2\r\n');
      await write('notes.txt', 'one\ntwo\n');
    });
    await likeWindows(second);
    await first.write('notes.txt', 'one\ntwo\nthree\n');
    await first.write('.env', 'API_SECRET=x\nLINUX=1\n');
    await first.send('From Linux');

    await second.receive();
    // Public texts follow the system, private files are exactly those that were sent.
    expect(await second.read('notes.txt')).toBe('one\r\ntwo\r\nthree\r\n');
    expect(await second.read('.env')).toBe('API_SECRET=x\nLINUX=1\n');
    expect(await second.read('.env.production')).toBe('A=1\r\nB=2\r\n');
    // A disk without execution bits.
    await chmod(path.join(second.root, 'run.sh'), 0o644);
    expect(await second.status()).toEqual(['', '']);
    expect(await second.send()).toMatchObject({
      private: { status: 'up-to-date' },
      public: { status: 'up-to-date' },
    });

    await second.write('notes.txt', 'one\r\ntwo\r\nfour\r\n');
    await second.write('run.sh', '#!/bin/sh\r\necho windows\r\n');
    await second.write('.env', 'API_SECRET=x\r\nLINUX=1\r\n');
    await second.send('From Windows');
    await first.receive();
    expect(await first.read('notes.txt')).toBe('one\ntwo\nfour\n');
    expect(await first.read('run.sh')).toBe('#!/bin/sh\necho windows\n');
    if (!isWindows) expect((await stat(path.join(first.root, 'run.sh'))).mode & 0o111).not.toBe(0);
    // Sent as it was, and the preview had warned about it.
    expect(await first.read('.env')).toBe('API_SECRET=x\r\nLINUX=1\r\n');
    expect(await first.status()).toEqual(['', '']);
    expect((await first.send()).private.status).toBe('up-to-date');
    if (!isWindows)
      expect(await okGit(folder.publicServer, 'ls-tree', 'main', 'run.sh')).toContain('100755');
  });

  it('joins a .env changed on both systems', async () => {
    const { first, second } = await createPair((folder) => folder.write('.env', 'A=1\nB=1\n'));
    await likeWindows(second);
    await second.write('.env', 'A=1\r\nB=2\r\n');
    await second.send();
    await first.write('.env', 'A=3\nB=1\n');
    expect((await first.receive()).result.status).toBe('done');
    expect(await first.read('.env')).toBe('A=3\nB=2\n');
  });

  it('sends a file whose name Windows keeps for itself, and does not lose it', async () => {
    const { folder, first } = await createMachine();
    await first.write('src/aux.js', 'reserved\n');
    const sent = { private: { status: 'sent' }, public: { status: 'sent' } };
    expect(await first.send()).toMatchObject(sent);
    await first.write('src/aux.js', 'changed\n');
    expect(await first.send()).toMatchObject(sent);
    for (const server of [folder.privateServer, folder.publicServer])
      expect(await okGit(server, 'ls-tree', '-r', '--name-only', 'main')).toContain('src/aux.js');
    for (const server of [folder.privateServer, folder.publicServer])
      expect(await okGit(server, 'cat-file', '-p', 'main:src/aux.js')).toBe('changed');
    const { machine, recovery } = await recoverOn(folder, 'windows', { platform: 'win32' });
    expect(recovery.impossible).toEqual(['src/aux.js']);
    await machine.write('src/app.js', 'from Windows\n');
    expect(await machine.send()).toMatchObject(sent);
    expect(await okGit(folder.privateServer, 'show', 'main:src/aux.js')).toBe('changed');
  });

  // Needs a disk that tells capitals apart.
  it.skipIf(isWindows)('leaves in the repositories what Windows cannot hold', async () => {
    const { folder, first } = await createMachine();
    await first.write('src/aux.js', 'reserved\n');
    await first.write('Notes.md', 'capital\n');
    await first.write('notes.md', 'small\n');
    await first.write('private/con', 'reserved\n');
    await first.send();
    const { machine, recovery } = await recoverOn(folder, 'windows', { platform: 'win32' });
    expect(recovery.impossible.sort()).toEqual(['notes.md', 'private/con', 'src/aux.js']);
    expect(await exists(path.join(machine.root, 'src/aux.js'))).toBe(false);
    expect(await machine.read('Notes.md')).toBe('capital\n');
    expect(await machine.status()).toEqual(['', '']);

    // Working there does not delete them, on either side.
    await machine.write('src/app.js', 'from Windows\n');
    expect(await machine.send()).toMatchObject({
      private: { status: 'sent' },
      public: { status: 'sent' },
    });
    await first.write('src/aux.js', 'changed\n');
    await first.receive();
    expect(await first.read('src/aux.js')).toBe('changed\n');
    expect(await first.read('notes.md')).toBe('small\n');
    await first.send();
    const { result } = await machine.receive({ platform: 'win32' });
    expect(result).toMatchObject({ status: 'done' });
    if (result.status === 'done') expect(result.impossible).toHaveLength(3);
    expect(await exists(path.join(machine.root, 'src/aux.js'))).toBe(false);
    expect(await machine.status()).toEqual(['', '']);
  });

  it('renames a file by its capitals only', async () => {
    const { first, second } = await createPair((folder) => folder.write('Readme.md', 'text\n'));
    await second.remove('Readme.md');
    await second.write('README.md', 'text\n');
    await second.send();
    const { result } = await first.receive({ platform: 'win32' });
    expect(result).toMatchObject({ status: 'done', impossible: [], aside: [] });
    expect(await first.read('README.md')).toBe('text\n');
    expect(await first.status()).toEqual(['', '']);
  });

  it('keeps names whatever the encoding of their accents, and long paths', async () => {
    const decomposed = 'e\u0301te\u0301.txt';
    const long = `${'folder-with-a-long-name/'.repeat(12)}file.txt`;
    const { first, second } = await createPair(async (folder) => {
      await folder.write(decomposed, 'NFD\n');
      await folder.write('été.txt', 'NFC\n');
      await folder.write(long, 'deep\n');
    });
    expect(await second.read(decomposed)).toBe('NFD\n');
    expect(await second.read('été.txt')).toBe('NFC\n');
    expect(await second.read(long)).toBe('deep\n');
    await second.write(decomposed, 'changed\n');
    await second.send();
    await first.receive();
    expect(await first.read(decomposed)).toBe('changed\n');
    expect(await first.read('été.txt')).toBe('NFC\n');
  });
});
