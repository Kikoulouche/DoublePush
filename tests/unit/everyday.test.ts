import { mkdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../src/app/shared/contract';
import { isThisMachine } from '../../src/app/shared/address';
import { quickMessage } from '../../src/app/shared/message';
import { exportProfile, parseProfile } from '../../src/app/shared/schema';
import { DEFAULTS } from '../../src/app/shared/settings';
import { cleanAnswer, messagePrompt } from '../../src/core/ai/prompt';
import { composeDiff, shorten } from '../../src/core/ai/publicDiff';
import { databaseSchema } from '../../src/core/database/config';
import { envPassword, findDatabases } from '../../src/core/database/env';
import { exportPath, isExport } from '../../src/core/database/place';
import { envKeys } from '../../src/core/projects/envExample';
import { waitingSince } from '../../src/core/projects/waiting';
import { lookInside } from '../../src/core/release/archive';
import {
  compareVersions,
  formatVersion,
  nextVersion,
  parseVersion,
  readChange,
  suggestedStep,
  type Version,
} from '../../src/core/release/semver';
import { desktopEntry, isAutostarted, setAutostart } from '../../src/platform/autostart';
import { databaseConfig } from '../helpers/dump';
import { temporaryDirectory } from '../helpers/sandbox';
import { FAKE } from '../helpers/secrets';

vi.mock('electron', () => ({ nativeImage: {}, nativeTheme: {}, Menu: {}, Tray: {} }));
const { stateOf, trayMenu, worstOf } = await import('../../src/app/main/tray');

const version = (text: string): Version => {
  const found = parseVersion(text);
  if (!found) throw new Error(text);
  return found;
};

describe('the names of a .env', () => {
  it('come out without anything of the values', () => {
    const text = [
      '# COMMENTED=1',
      'PLAIN=value',
      ' export SPACED = "quoted # not a comment"',
      'EMPTY=',
      'URL=https://me:password@host/?A=b',
      'MULTI="first',
      'INSIDE=hidden',
      'last"',
      `KEY="${FAKE.privateKey}`,
      'b3BlbnNzaC1rZXktdjEAAAAABG5vbmU=',
      '-----END KEY-----"',
      FAKE.privateKey,
      'QyNTUxOQAAACDabcdefghijkl=',
      '-----END OPENSSH PRIVATE KEY-----',
      'PLAIN=again',
      'yaml: value',
      'not a line',
    ].join('\n');
    expect(envKeys(text)).toEqual(['PLAIN', 'SPACED', 'EMPTY', 'URL', 'MULTI', 'KEY', 'yaml']);
    expect(envKeys('AbCdEfGhIjKlMnOpQrStUv==\nOK=1')).toEqual(['OK']);
  });
});

describe('version numbers', () => {
  it('are read, ordered and followed as semver.org says', () => {
    for (const text of ['1.0', 'v1', '01.0.0', '1.0.0-01', '1.0.0 ', 'v1.0.0-a..b', '1.0.0-a.lock'])
      expect(parseVersion(text), text).toBeUndefined();
    const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11'];
    const all = [...order, '1.0.0', '1.0.1', '1.10.0', '2.0.0'];
    const mixed = [...all].reverse().map(version);
    expect(mixed.sort(compareVersions).map(formatVersion)).toEqual(all);
    const next = (text: string, step: 'major' | 'minor' | 'patch'): string =>
      formatVersion(nextVersion(version(text), step));
    expect(next('v1.2.3', 'patch')).toBe('v1.2.4');
    expect(next('1.2.3', 'minor')).toBe('1.3.0');
    expect(next('v1.2.3', 'major')).toBe('v2.0.0');
    expect(next('v2.0.0-beta.1', 'patch')).toBe('v2.0.0');
  });

  it('follow what the messages say', () => {
    const step = (from: string, ...subjects: string[]): string =>
      suggestedStep(
        subjects.map((subject) => readChange(subject)),
        version(from),
      );
    expect(step('1.0.0', 'Update', 'fix: a')).toBe('patch');
    expect(step('1.0.0', 'fix: a', 'feat(cart): b')).toBe('minor');
    expect(step('1.0.0', 'feat!: b')).toBe('major');
    expect(step('0.3.0', 'feat!: b')).toBe('minor');
    expect(readChange('chore: x', 'BREAKING CHANGE: y').kind).toBe('breaking');
  });
});

describe('archives', () => {
  const zip = (name: string, content: Buffer, flags = 0): Buffer => {
    const packed = deflateRawSync(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(30 + name.length + packed.length, 16);
    const file = Buffer.from(name);
    return Buffer.concat([local, file, packed, central, file, end]);
  };
  const read = (name: string, data: Buffer): { readable: boolean; found: string[] } => {
    const found: string[] = [];
    const readable = lookInside(name, data, (entry) => {
      found.push(`${entry.name}: ${entry.content.toString('latin1').slice(0, 20)}`);
    });
    return { readable, found };
  };

  it('are opened, one inside of the other', () => {
    const inner = zip('.env', Buffer.from('A=1'));
    expect(read('a.zip', zip('in.zip', inner)).found).toContain('a.zip/in.zip/.env: A=1');
    expect(read('a.zip', zip('x.txt', Buffer.from('hi')))).toEqual({
      readable: true,
      found: ['a.zip/x.txt: hi'],
    });
  });

  it('that cannot be read entirely say so', () => {
    expect(read('a.zip', zip('x', Buffer.from('hi'), 1)).readable).toBe(false);
    expect(read('a.zip', zip('x', Buffer.from('hi')).subarray(10)).readable).toBe(false);
    expect(read('a.exe', Buffer.from('MZ\0\0')).readable).toBe(false);
    expect(read('a.7z', Buffer.from('7z\xbc\xaf\x27', 'latin1')).readable).toBe(false);
    let bomb = Buffer.alloc(1000);
    for (let depth = 0; depth < 6; depth += 1) bomb = gzipSync(bomb);
    expect(read('a.gz', bomb).readable).toBe(false);
    expect(read('a.gz', gzipSync(Buffer.alloc(450 * 1024 * 1024))).readable).toBe(false);
    expect(read('a.txt', Buffer.from('hi')).readable).toBe(true);
  });
});

describe('the local AI', () => {
  it('only takes this machine for this machine', () => {
    for (const url of [
      'http://127.0.0.1:11434',
      'http://localhost:1',
      'http://[::1]:1',
      'http://127.9.9.9',
    ])
      expect(isThisMachine(url), url).toBe(true);
    for (const url of [
      ...['http://127.0.0.1.example.invalid', 'http://localhost.example.invalid', 'http://0.0.0.0'],
      ...['http://192.168.1.4', 'https://127.0.0.1@example.invalid', 'nothing', ''],
    ])
      expect(isThisMachine(url), url).toBe(false);
  });

  it('gets a shorter text that says what was cut', () => {
    expect(shorten('a\nb\nc\nd', 4)).toBe('a\nb\n[… 2 more lines left out]');
    const text = composeDiff([
      { path: 'large.js', diff: '+x\n'.repeat(100_000) },
      { path: 'small.js', diff: 'the small one' },
    ]);
    expect(text.length).toBeLessThan(25_000);
    expect(text).toContain('the small one');
    expect(text).toContain('more lines left out');
  });

  it('gives a text without its wrapping', () => {
    expect(cleanAnswer('<think>a\nb</think>\n"Add a cart"')).toBe('Add a cart');
    expect(cleanAnswer('```text\nAdd\n\n- a\n```')).toBe('Add\n\n- a');
    expect(cleanAnswer('Say "yes" to "no"')).toBe('Say "yes" to "no"');
    expect(cleanAnswer('a\u001b[31m\u202eb')).toBe('a[31mb');
    expect(cleanAnswer('x'.repeat(9000))).toHaveLength(8000);
  });

  it('is told what the user prefers', () => {
    const wanted = { language: 'fr', style: 'conventional', instructions: 'Be brief' } as const;
    const { system, user } = messagePrompt('+a', wanted, 'mark');
    expect(system).toMatch(/French[\s\S]*Conventional[\s\S]*Be brief/);
    expect(user).toBe('<mark>\n+a\n</mark>');
  });

  it('is never turned on, nor sent elsewhere, by a profile', () => {
    const far = 'https://ai.example.invalid';
    const ai = { ...DEFAULTS.ai, enabled: true, url: far, accepted: far };
    const file = (settings: object): string =>
      JSON.stringify({ doublepush: 'settings', version: 1, settings });
    expect(parseProfile(file({ mode: 'advanced' }))).toEqual({ mode: 'advanced' });
    expect(parseProfile(file({ ai }))).toBeUndefined();
    expect(parseProfile(file({ databases: {} }))).toBeUndefined();
    expect(exportProfile({ ...DEFAULTS, ai })).not.toContain(far);
  });
});

describe('the database', () => {
  it('is recognized in the usual .env files', async () => {
    const read = async (text: string) => {
      const root = await temporaryDirectory();
      await writeFile(path.join(root, '.env'), text);
      return { root, found: (await findDatabases(root))[0] };
    };
    const symfony = await read('DATABASE_URL="postgresql://app:p%40ss@db:5433/shop?x=1"\n');
    expect(symfony.found).toEqual({
      ...{ file: '.env', engine: 'postgresql', host: 'db', port: 5433, database: 'shop' },
      ...{ user: 'app', passwordKey: 'DATABASE_URL' },
    });
    expect(await envPassword(symfony.root, '.env', 'DATABASE_URL')).toBe('p@ss');
    const laravel = await read("DB_CONNECTION=pgsql\nDB_DATABASE=shop\nDB_PASSWORD='a b#c' # x\n");
    expect(laravel.found).toMatchObject({ engine: 'postgresql', port: 5432, user: 'postgres' });
    expect(await envPassword(laravel.root, '.env', 'DB_PASSWORD')).toBe('a b#c');
    expect((await read('DB_CONNECTION=sqlite\nDB_DATABASE=x\n')).found).toBeUndefined();
    await expect(envPassword(laravel.root, 'src/app.js', 'A')).rejects.toThrow('not a .env');
    await expect(envPassword(laravel.root, '../.env', 'A')).rejects.toThrow();
  });

  it('is described by values no program could take for an option', () => {
    expect(databaseSchema.safeParse(databaseConfig()).success).toBe(true);
    for (const change of [
      { database: '--all-databases' },
      { database: 'a b=c' },
      { tables: ['--where=1'] },
      { user: 'a\nb' },
      { place: { kind: 'container', runtime: 'podman', name: '--privileged' } },
      { place: { kind: 'local', host: '-h', port: 1 } },
      { limitMb: 0 },
    ] as const)
      expect(
        databaseSchema.safeParse({ ...databaseConfig(), ...change }).success,
        JSON.stringify(change),
      ).toBe(false);
  });

  it('is exported to one place only', () => {
    expect(exportPath('shop')).toBe('.doublepush/base/shop.sql');
    expect(isExport(exportPath('../../x y'))).toBe(true);
    for (const file of ['.doublepush/base/a/b.sql', '.doublepush/shop.sql', 'base/shop.sql'])
      expect(isExport(file), file).toBe(false);
  });
});

describe('waiting', () => {
  it('counts from the last send, or from the change if it is later', async () => {
    const root = await temporaryDirectory();
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'a'), '');
    const now = Date.parse('2026-01-10T00:00:00Z');
    const day = 86_400_000;
    await utimes(path.join(root, 'src', 'a'), new Date(now - 3 * day), new Date(now - 3 * day));
    const since = (changed: string[], times: number[], last: number | null) => {
      const lastSend = last === null ? null : new Date(last).toISOString();
      return waitingSince({ repo: { root } }, changed, { times, lastSend }, now);
    };
    expect(await since([], [], null)).toBeUndefined();
    expect(await since(['src/a'], [], null)).toBe(now - 3 * day);
    expect(await since(['src/a'], [], now - day)).toBe(now - day);
    expect(await since(['src/a'], [now - 5 * day], now - 9 * day)).toBe(now - 5 * day);
  });
});

const summary = (change: Partial<ProjectSummary> = {}): ProjectSummary =>
  ({
    id: 'a',
    name: 'Shop',
    group: '',
    branch: 'main',
    folder: '/x',
    lastSend: null,
    changes: 0,
    exposed: false,
    busy: false,
    failure: null,
    private: { state: 'up-to-date', failure: null },
    public: null,
    ...change,
  }) as ProjectSummary;

describe('the icon near the clock', () => {
  const side = (state: string) => ({ state, failure: null }) as ProjectSummary['private'];

  it('shows the most pressing state', () => {
    const waiting = summary({ changes: 2 });
    const offline = summary({ private: side('offline') });
    const blocked = summary({ public: side('blocked') });
    expect([summary(), waiting, offline, blocked].map(stateOf)).toEqual([
      ...['ok', 'to-send', 'offline', 'blocked'],
    ]);
    expect(stateOf(summary({ exposed: true, private: side('offline') }))).toBe('blocked');
    expect(worstOf([])).toBe('ok');
    expect(worstOf([summary(), waiting, offline])).toBe('offline');
    expect(worstOf([offline, blocked, waiting])).toBe('blocked');
  });

  it('offers to send what waits, and only that', () => {
    const called: string[] = [];
    const act = (name: string) => () => void called.push(name);
    const actions = {
      ...{ text: (key: string) => key, show: act('show'), open: act('open') },
      ...{ send: act('send'), quit: act('quit') },
    };
    const menu = trayMenu(
      [summary({ name: 'R&D', changes: 1 }), summary({ name: 'Calm' })],
      actions,
    );
    expect(menu.map(({ label }) => label)).toEqual([
      ...['tray.show', undefined, 'R&&D (tray.state.to-send)', undefined, 'tray.quit'],
    ]);
    const inside = menu[2]?.submenu as { label: string; click: () => void }[];
    expect(inside.map(({ label }) => label)).toEqual(['tray.send', 'tray.open']);
    inside[0]?.click();
    expect(called).toEqual(['send']);
    const gone = trayMenu(
      [summary({ changes: 1, exposed: true, failure: { code: 'folder-missing', message: '' } })],
      actions,
    );
    expect((gone[2]?.submenu as object[]).length).toBe(1);
  });
});

describe('starting with the computer', () => {
  it('writes a file the desktops understand, and takes it away', async () => {
    const home = await temporaryDirectory();
    expect(desktopEntry(['/opt/a b/x', '100%', 'q"$`\\'])).toContain(
      'Exec="/opt/a b/x" "100%%" "q\\\\"\\\\$\\\\`\\\\\\\\"\n',
    );
    expect(await isAutostarted(home)).toBe(false);
    await setAutostart(home, ['/opt/doublepush', '--at-login']);
    expect(await isAutostarted(home)).toBe(true);
    await writeFile(
      path.join(home, 'autostart/doublepush.desktop'),
      '[Desktop Entry]\nHidden=true\n',
    );
    expect(await isAutostarted(home)).toBe(false);
    await setAutostart(home, null);
    expect(await isAutostarted(home)).toBe(false);
  });
});

describe('the message of a quick send', () => {
  it('follows the template and the format of the project', () => {
    const project = { name: 'Shop', branch: 'main', changes: 3 };
    expect(quickMessage({ templates: [], conventional: false }, project, 'Update')).toBe('Update');
    expect(
      quickMessage({ templates: ['{files} in {project}'], conventional: true }, project, 'x'),
    ).toBe('chore: 3 in Shop');
  });
});
