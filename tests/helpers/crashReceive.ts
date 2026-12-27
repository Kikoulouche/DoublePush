import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { expect } from 'vitest';
import { exists } from '../../src/core/projects/copy';
import { openProject } from '../../src/core/projects/project';
import { listProjects, listStores } from '../../src/core/projects/record';
import { resumeRecoveries } from '../../src/core/projects/recover';
import { resumeReceive } from '../../src/core/sync/apply';
import { bundleChild, runChild } from './crash';
import type { Folder } from './folder';
import { createMachine, createPair, machineOf, type Pair } from './machines';
import { allObjects, okGit } from './sandbox';
import { FAKE } from './secrets';

const WORKERS = 4;

async function atEach(
  total: number,
  from: number,
  every: number,
  check: (n: number) => Promise<void>,
): Promise<void> {
  expect(total).toBeGreaterThan(20);
  const points: number[] = [];
  for (let n = from; n <= total; n += every) points.push(n);
  const worker = async (): Promise<void> => {
    for (let n = points.shift(); n !== undefined; n = points.shift()) await check(n);
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));
}

/** The other machine added, changed, renamed and deleted files, and this one has its own work. */
async function ready(): Promise<Pair> {
  const pair = await createPair(async (folder) => {
    await folder.write('old/private.key.txt', 'to be renamed\n');
    await folder.write('src/gone.js', 'gone\n');
  });
  const { first, second } = pair;
  await second.write('.env', `API_SECRET=${FAKE.envValue}\nTHEIRS=1\n`);
  await second.write('new/.env.production', 'to be renamed\n');
  await second.remove('old');
  await second.remove('src/gone.js');
  await second.write('src/app.js', 'console.log("theirs");\n');
  await second.send();
  await first.write('.env', `API_SECRET=${FAKE.envValue}\nMINE=1\n`);
  await first.write('src/mine.js', 'mine\n');
  return pair;
}

/** Kills a reception before one action in `every`, restarts, then receives and sends again. */
export async function crashReceiving(from: number, every: number): Promise<void> {
  const sample = await ready();
  const script = await bundleChild(sample.folder.directory);
  const run = (folder: Folder, n: number, id: string): Promise<number | undefined> =>
    runChild(script, folder, 'applying', n, { receive: id });
  const total = (await run(sample.folder, 0, sample.first.project.record.id)) ?? 0;
  // Twice fewer points on Windows, where each one takes much longer.
  await atEach(total, from, process.platform === 'win32' ? 2 * every : every, async (n) => {
    const { folder, first } = await ready();
    const { id } = first.project.record;
    expect(await run(folder, n, id)).toBeUndefined();

    const project = await openProject(id, first.context);
    await resumeReceive(project);
    const machine = await machineOf(first.context, id);
    expect((await machine.receive()).result.status, `action ${n}`).toBe('done');
    const { root } = machine;
    const read = (file: string): Promise<string> => machine.read(file);
    expect(await read('.env')).toBe(`API_SECRET=${FAKE.envValue}\nMINE=1\nTHEIRS=1\n`);
    expect(await read('src/mine.js')).toBe('mine\n');
    expect(await read('src/app.js')).toContain('theirs');
    expect(await read('new/.env.production')).toBe('to be renamed\n');
    expect(await exists(path.join(root, 'old'))).toBe(false);
    expect(await exists(path.join(root, 'src/gone.js'))).toBe(false);
    expect(await exists(path.join(root, '.doublepush'))).toBe(false);
    expect((await machine.status())[1]).toBe('');
    // Nothing was in the way of anything.
    expect(await exists(project.store.backups)).toBe(false);
    const sent = await machine.send();
    expect([sent.private.status, sent.public.status], `action ${n}`).toEqual(['sent', 'sent']);
    expect((await allObjects(folder.publicServer)).includes(FAKE.envValue)).toBe(false);
    await okGit(folder.privateServer, 'fsck', '--strict');
    await okGit(folder.publicServer, 'fsck', '--strict');
  });
}

/** Kills the recovery of a project before one action in `every`, then restarts. */
export async function crashRecovering(from: number, every: number): Promise<void> {
  const { folder, first } = await createMachine();
  await first.send();
  const script = await bundleChild(folder.directory);
  const { publicServer: publicUrl, privateServer: privateUrl, directory } = folder;
  const placeOf = async (name: string): Promise<{ folder: Folder; parent: string }> => {
    const parent = path.join(directory, name);
    await mkdir(parent);
    const dataDirectory = path.join(directory, `data ${name}`);
    return { folder: { ...folder, context: { ...folder.context, dataDirectory } }, parent };
  };
  const run = (place: Folder, parent: string, n: number): Promise<number | undefined> => {
    const choices = { name: 'Shop', parent, folder: 'shop', publicUrl, language: 'en' };
    return runChild(script, place, 'applying', n, { recover: { privateUrl, choices } });
  };
  const sample = await placeOf('sample');
  const total = (await run(sample.folder, sample.parent, 0)) ?? 0;
  await atEach(total, from, every, async (n) => {
    const { folder: place, parent } = await placeOf(`place ${n}`);
    expect(await run(place, parent, n)).toBeUndefined();
    const { context } = place;
    await resumeRecoveries(context);
    const [record] = await listProjects(context.dataDirectory);
    if (record) {
      const machine = await machineOf(context, record.id);
      expect(await machine.read('.env')).toContain(FAKE.envValue);
      expect(await machine.status()).toEqual(['', '']);
      expect(await readdir(parent)).toEqual(['shop']);
    } else {
      expect(await readdir(parent), `action ${n}`).toEqual([]);
      expect(await listStores(context.dataDirectory)).toEqual([]);
    }
  });
}
