import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { exists } from '../../src/core/projects/copy';
import {
  readEnvValues,
  readMarked,
  readVersions,
  type Resolution,
} from '../../src/core/sync/receive';
import { createPair, resolveAll, type Pair } from '../helpers/machines';
import { allObjects, okGit } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

/** Both machines change the same file, and the second one sends first. */
async function clash(file: string, mine: string, theirs: string): Promise<Pair> {
  const pair = await createPair();
  await pair.second.write(file, theirs);
  await pair.second.send('Theirs');
  await pair.first.write(file, mine);
  return pair;
}

describe('a conflict on a .env', () => {
  const secret = `API_SECRET=${FAKE.envValue}`;

  it('joins the keys that each side changed, without asking', async () => {
    const { first } = await clash('.env', `${secret}\nMINE=1\n`, `${secret}\nTHEIRS=2\n`);
    expect((await first.receive()).result).toMatchObject({ status: 'done' });
    expect(await first.read('.env')).toBe(`${secret}\nMINE=1\nTHEIRS=2\n`);
  });

  it('asks key by key, and never gives a value away', async () => {
    const mine = 'API_SECRET=value-of-this-machine\nPORT=1\nLOCAL=yes\n';
    const theirs = 'API_SECRET=value-of-the-other\nPORT=2\n';
    const { folder, first, second } = await clash('.env', mine, theirs);
    const before = await first.read('.env');
    const { result, pending } = await first.receive();
    expect(result).toEqual({
      status: 'conflicts',
      conflicts: [
        {
          id: pending[0]?.id,
          path: '.env',
          private: true,
          kind: 'env',
          mine: 'present',
          theirs: 'present',
          keys: [
            { key: 'API_SECRET', mine: 'value', theirs: 'value' },
            { key: 'PORT', mine: 'value', theirs: 'value' },
          ],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('value-of');
    // Nothing moved while the user thinks. Shown only when asked for.
    expect(await first.read('.env')).toBe(before);
    const [conflict] = pending;
    if (!conflict) throw new Error('no conflict');
    expect(await readEnvValues(first.project, conflict, 'API_SECRET')).toEqual({
      mine: 'value-of-this-machine',
      theirs: 'value-of-the-other',
    });
    await expect(readEnvValues(first.project, conflict, 'LOCAL')).rejects.toThrow(
      'not in conflict',
    );

    // Half an answer is not one.
    const half = { choice: 'keys', keys: { PORT: 'theirs' } } as const;
    expect((await first.receive({ resolutions: resolveAll(pending, half) })).result.status).toBe(
      'conflicts',
    );
    const keys = { API_SECRET: 'mine', PORT: 'theirs' } as const;
    const resolutions = resolveAll(pending, { choice: 'keys', keys });
    expect((await first.receive({ resolutions })).result).toMatchObject({ status: 'done' });
    expect(await first.read('.env')).toBe('API_SECRET=value-of-this-machine\nPORT=2\nLOCAL=yes\n');

    await first.send();
    await second.receive();
    expect(await second.read('.env')).toBe(await first.read('.env'));
    const objects = await allObjects(folder.publicServer);
    expect(objects.includes('value-of')).toBe(false);
  });
});

describe('a conflict on another file', () => {
  it('keeps mine, or the one of the server', async () => {
    for (const choice of ['mine', 'theirs'] as const) {
      const { first, second } = await clash('src/app.js', 'mine\n', 'theirs\n');
      const { result, pending } = await first.receive();
      expect(result).toMatchObject({ conflicts: [{ kind: 'text', private: false }] });
      const conflict = pending[0];
      if (!conflict) throw new Error('no conflict');
      expect(await readVersions(first.project, conflict)).toEqual({
        mine: 'mine\n',
        theirs: 'theirs\n',
      });
      await first.receive({ resolutions: resolveAll(pending, { choice }) });
      expect(await first.read('src/app.js')).toBe(`${choice}\n`);
      // Nothing of the marks anywhere, and both sides follow.
      expect(await first.send()).toMatchObject({
        private: { status: 'sent' },
        public: { status: choice === 'mine' ? 'sent' : 'up-to-date' },
      });
      await second.receive();
      expect(await second.read('src/app.js')).toBe(`${choice}\n`);
      expect(await second.status()).toEqual(['', '']);
      expect((await allObjects(first.root)).includes('<<<<<<<')).toBe(false);
    }
  });

  it('takes an edited version, once no mark is left', async () => {
    const { first } = await clash('src/app.js', 'mine\n', 'theirs\n');
    const { pending } = await first.receive();
    const [conflict] = pending;
    if (!conflict) throw new Error('no conflict');
    const marked = await readMarked(first.project, conflict, { mine: 'here', theirs: 'there' });
    expect(marked).toBe('<<<<<<< here\nmine\n=======\ntheirs\n>>>>>>> there\n');
    const edited = (content: string): Parameters<typeof first.receive>[0] => ({
      resolutions: resolveAll(pending, { choice: 'edited', content }),
    });
    await expect(first.receive(edited(marked))).rejects.toMatchObject({
      code: 'conflict-unresolved',
    });
    expect(await first.read('src/app.js')).toBe('mine\n');
    await first.receive(edited('both\n'));
    expect(await first.read('src/app.js')).toBe('both\n');
  });

  it('asks when one side deleted what the other changed', async () => {
    const { first, second } = await createPair();
    await second.remove('src/app.js');
    await second.send();
    await first.write('src/app.js', 'still needed\n');
    const { result, pending } = await first.receive();
    expect(result).toMatchObject({
      conflicts: [{ path: 'src/app.js', kind: 'other', mine: 'present', theirs: 'deleted' }],
    });
    expect(await first.read('src/app.js')).toBe('still needed\n');
    await first.receive({ resolutions: resolveAll(pending, { choice: 'theirs' }) });
    expect(await exists(path.join(first.root, 'src/app.js'))).toBe(false);
    expect(await first.status()).toEqual(['', '']);
  });

  it('asks again when a version changed since the answer', async () => {
    const { first } = await clash('src/app.js', 'mine\n', 'theirs\n');
    const { pending } = await first.receive();
    const resolutions = resolveAll(pending, { choice: 'theirs' });
    await first.write('src/app.js', 'better\n');
    const { result } = await first.receive({ resolutions });
    expect(result.status).toBe('conflicts');
    expect(await first.read('src/app.js')).toBe('better\n');
  });

  it('settles a file and a folder of the same name', async () => {
    const { folder, first, second } = await createPair();
    await second.write('notes/today.txt', 'folder\n');
    await second.send();
    await first.write('notes', 'file\n');
    // Both sides are late, and the public one is merged on top of a commit made meanwhile.
    await first.git('add', 'notes');
    await first.git('commit', '-q', '-m', 'By hand');
    let resolutions = new Map<string, Resolution>();
    let { result, pending } = await first.receive();
    for (let turn = 0; turn < 3 && result.status === 'conflicts'; turn += 1) {
      resolutions = new Map([...resolutions, ...resolveAll(pending, { choice: 'mine' })]);
      ({ result, pending } = await first.receive({ resolutions }));
    }
    expect(result.status).toBe('done');
    expect(await first.read('notes/today.txt')).toBe('folder\n');
    expect(await first.read('notes~this-machine')).toBe('file\n');
    expect(await okGit(folder.privateServer, 'for-each-ref')).not.toContain('this-machine');
  });

  it('merges by itself changes made far from each other', async () => {
    const lines = Array.from({ length: 30 }, (_, index) => `line ${index}`);
    const text = (at: number, value: string): string =>
      [...lines.slice(0, at), value, ...lines.slice(at + 1)].join('\n') + '\n';
    const { first, second } = await createPair((folder) =>
      folder.write('src/long.js', lines.join('\n') + '\n'),
    );
    await second.write('src/long.js', text(28, 'theirs'));
    await second.send();
    await first.write('src/long.js', text(1, 'mine'));
    expect((await first.receive()).result).toMatchObject({ status: 'done' });
    const merged = await first.read('src/long.js');
    expect(merged).toContain('mine');
    expect(merged).toContain('theirs');
  });
});
