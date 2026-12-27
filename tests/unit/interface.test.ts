import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import themes from '../../charte/themes.json';
import { isProtected, KeyringStore, openSecretStore } from '../../src/app/main/keyring';
import { isOwnPage, servePage } from '../../src/app/main/pages';
import { SettingsFile } from '../../src/app/main/settings';
import { DEFAULTS } from '../../src/app/shared/settings';
import { inputs } from '../../src/app/shared/contract';
import { isInsecure, size, when } from '../../src/app/renderer/ui/format';
import { commandLog, runGit } from '../../src/core/git/run';
import { closestLanguage, LANGUAGE_CODES, translate } from '../../src/i18n';
import fr from '../../src/i18n/fr.json';
import { temporaryDirectory } from '../helpers/sandbox';

const placeholders = (text: string): string[] =>
  [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(([, name = '']) => name))].sort();

describe('texts', () => {
  it('exist in every language, with the same values to fill in', async () => {
    const folder = new URL('../../src/i18n/', import.meta.url);
    const files = (await readdir(folder)).filter((name) => name.endsWith('.json'));
    expect(files.sort()).toEqual(LANGUAGE_CODES.map((code) => `${code}.json`).sort());
    for (const file of files) {
      const texts = JSON.parse(await readFile(new URL(file, folder), 'utf8')) as Record<
        string,
        string
      >;
      expect(Object.keys(texts).sort(), file).toEqual(Object.keys(fr).sort());
      for (const [key, text] of Object.entries(fr)) {
        expect(texts[key]?.trim(), `${file}: ${key}`).not.toBe('');
        // "One file" may do without its number.
        if (!key.endsWith('.one'))
          expect(placeholders(texts[key] ?? ''), `${file}: ${key}`).toEqual(placeholders(text));
      }
    }
  });

  it('are in the language of the system, or in English', () => {
    expect(['fr-CA', 'FR', 'en_GB', 'frr', 'de', '', undefined].map(closestLanguage)).toEqual([
      ...['fr', 'fr', 'en', 'en', 'en', 'en', 'en'],
    ]);
  });

  it('are all used', async () => {
    const root = new URL('../../src/', import.meta.url);
    const names = (await readdir(root, { recursive: true })).filter((name) => /\.tsx?$/.test(name));
    const sources = (
      await Promise.all(names.map((name) => readFile(new URL(name, root), 'utf8')))
    ).join('\n');
    // Keys put together at run time: `error.${code}.what`.
    const patterns = [...sources.matchAll(/`([a-z][\w.-]*\.(?:[\w.-]|\$\{[^{}]*\})*)`/gi)]
      .map(([, text = '']) => text)
      .filter((text) => text.includes('${'))
      .map((text) => new RegExp(`^${text.replaceAll('.', '\\.').replace(/\$\{[^{}]*\}/g, '.+')}$`));
    const unused = Object.keys(fr)
      .map((key) => key.replace(/\.(one|other)$/, ''))
      .filter((key) => !sources.includes(`'${key}'`) && !patterns.some((item) => item.test(key)));
    expect(unused).toEqual([]);
  });

  it('count properly', () => {
    const zero = translate('fr', 'changes.kept', { count: 0 });
    const one = translate('fr', 'changes.kept', { count: 1 });
    const two = translate('fr', 'changes.kept', { count: 2 });
    expect([zero, one, two]).toEqual([
      '0 fichier retenu côté privé',
      '1 fichier retenu côté privé',
      '2 fichiers retenus côté privé',
    ]);
    expect(translate('en', 'changes.kept', { count: 0 })).toMatch(/^0 files/);
  });

  it('put a value in as it is', () => {
    expect(translate('en', 'projects.open', { name: '$& {name} <b>' })).toContain('$& {name} <b>');
  });
});

describe('colours', () => {
  const luminance = (color: string): number => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
      const value = parseInt(color.slice(at, at + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string): number => {
    const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };

  it.each(['petrole', 'brume', 'contraste'] as const)('are readable in %s', (name) => {
    const { couleurs } = themes[name];
    const grounds = [couleurs.fond, couleurs.surface, couleurs['surface-2']];
    const texts = [
      couleurs.texte,
      couleurs['texte-doux'],
      couleurs.public,
      couleurs.prive,
      couleurs.danger,
      couleurs.succes,
    ];
    for (const ground of grounds)
      for (const text of texts)
        expect(contrast(text, ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    for (const [text, ground] of [
      [couleurs.public, couleurs['public-fond']],
      [couleurs.prive, couleurs['prive-fond']],
      [couleurs.texte, couleurs['danger-fond']],
      [couleurs['sur-accent'], couleurs.accent],
    ] as const)
      expect(contrast(text, ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    for (const ground of grounds)
      expect(contrast(couleurs.focus, ground)).toBeGreaterThanOrEqual(3);
    // The outline of a field: never drawn on the third ground.
    for (const ground of [couleurs.fond, couleurs.surface])
      expect(contrast(couleurs.bordure, ground)).toBeGreaterThanOrEqual(3);
  });
});

describe('the keyring', () => {
  /** Encrypts nothing, but puts the mark a system would. */
  const encryption = (mark: string, available = true) => ({
    isAsyncEncryptionAvailable: () => Promise.resolve(available),
    encryptStringAsync: (text: string) => Promise.resolve(Buffer.from(`${mark}${text}`)),
    decryptStringAsync: (data: Buffer) =>
      Promise.resolve({ result: data.toString().slice(mark.length), shouldReEncrypt: false }),
  });

  it('is only trusted when it protects something', () => {
    expect(isProtected(Buffer.from('v10abc'), 'linux')).toBe(false);
    expect(isProtected(Buffer.from('abc'), 'linux')).toBe(false);
    expect(isProtected(Buffer.from(''), 'linux')).toBe(false);
    expect(isProtected(Buffer.from('v11abc'), 'linux')).toBe(true);
    expect(isProtected(Buffer.from('v12abc'), 'linux')).toBe(true);
    expect(isProtected(Buffer.from('v10abc'), 'win32')).toBe(true);
  });

  it('is replaced by the memory when it uses the fixed key', async () => {
    const folder = await temporaryDirectory();
    for (const fake of [encryption('v10'), encryption('v11', false)]) {
      const { store, tokens } = await openSecretStore(folder, fake, 'linux');
      expect(tokens).toBe('session');
      await store.set('a', 'secret');
      expect(await store.get('a')).toBe('secret');
      expect(await readdir(folder)).toEqual([]);
    }
  });

  it('keeps the tokens when it is there', async () => {
    const folder = await temporaryDirectory();
    const first = await openSecretStore(folder, encryption('v11'), 'linux');
    expect(first.tokens).toBe('protected');
    await Promise.all([first.store.set('a', 'one'), first.store.set('b', 'two')]);
    const { store } = await openSecretStore(folder, encryption('v11'), 'linux');
    expect([await store.get('a'), await store.get('b')]).toEqual(['one', 'two']);
    await store.delete('a');
    expect(await store.get('a')).toBeUndefined();
    expect(await store.get('b')).toBe('two');
  });

  it('writes nothing if it disappears afterwards', async () => {
    const folder = await temporaryDirectory();
    const store = new KeyringStore(folder, encryption('v10'), 'linux');
    await expect(store.set('a', 'secret')).rejects.toThrow('keyring');
    expect(await readdir(folder)).toEqual([]);
  });
});

/** The real one refuses to hold addresses that are not valid. */
class FakeRequest extends Request {
  constructor(address: string, method: string) {
    super('https://a.example/', { method });
    Object.defineProperty(this, 'url', { value: address });
  }
}

describe('the page', () => {
  const get = async (folder: string, address: string, method = 'GET'): Promise<Response> =>
    servePage(folder, new FakeRequest(address, method));

  it('only receives the files of the interface', async () => {
    const root = await temporaryDirectory();
    const folder = path.join(root, 'renderer');
    await mkdir(folder);
    await writeFile(path.join(folder, 'index.html'), 'page');
    await writeFile(path.join(folder, 'notes.txt'), 'other');
    await writeFile(path.join(root, 'secret.html'), 'secret');
    const page = await get(folder, 'app://doublepush/');
    expect(await page.text()).toBe('page');
    const policy = page.headers.get('Content-Security-Policy') ?? '';
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toMatch(/unsafe|https?:|\*/);
    for (const address of [
      'app://doublepush/../secret.html',
      'app://doublepush/%2e%2e/secret.html',
      'app://doublepush/..%2fsecret.html',
      'app://doublepush/..%5csecret.html',
      'app://doublepush/%00.html',
      'app://doublepush/notes.txt',
      'app://doublepush/%E0%A4%A.html',
      'app://other/index.html',
      'https://doublepush/index.html',
    ]) {
      const response = await get(folder, address);
      expect(response.status, address).toBeGreaterThanOrEqual(400);
      expect(await response.text(), address).toBe('');
    }
    expect((await get(folder, 'app://doublepush/', 'POST')).status).toBe(403);
  });

  it('is recognised by its address', () => {
    expect(isOwnPage('app://doublepush/')).toBe(true);
    for (const address of ['app://doublepush.example/', 'https://doublepush/', 'file:///x', 'x'])
      expect(isOwnPage(address), address).toBe(false);
  });
});

describe('what the page may ask', () => {
  it('is checked', () => {
    const id = crypto.randomUUID();
    const send = inputs['project.send'];
    expect(send.safeParse({ id, message: 'x' }).success).toBe(true);
    expect(send.safeParse({ id: '../x', message: 'x' }).success).toBe(false);
    expect(send.safeParse({ id, message: 'x', force: true }).success).toBe(false);
    const change = inputs['app.settings'];
    expect(change.safeParse({ identity: { name: 'A\nB', email: 'a@b.c' } }).success).toBe(false);
    expect(change.safeParse({ identity: { name: 'A', email: 'a@b> x' } }).success).toBe(false);
    expect(change.safeParse({ version: 2 }).success).toBe(false);
  });
});

describe('settings', () => {
  it('start with the defaults, and never lose a simultaneous change', async () => {
    const folder = await temporaryDirectory();
    const file = new SettingsFile(folder);
    expect(await file.read()).toEqual(DEFAULTS);
    await Promise.all([
      file.change((settings) => ({ ...settings, theme: 'brume' })),
      file.change((settings) => ({ ...settings, mode: 'advanced' })),
    ]);
    expect(await new SettingsFile(folder).read()).toMatchObject({
      theme: 'brume',
      mode: 'advanced',
    });
  });
});

describe('formats', () => {
  const now = Date.parse('2030-05-20T12:00:00Z');
  const ago = (seconds: number): string => new Date(now - seconds * 1000).toISOString();

  it('say when', () => {
    expect(when(ago(5), 'fr', now)).toBe('maintenant');
    expect(when(ago(-60), 'fr', now)).toBe('maintenant'); // a clock that was set back
    expect(when(ago(150), 'fr', now)).toBe('il y a 2 minutes');
    expect(when(ago(3 * 3600 + 5), 'en', now)).toBe('3 hours ago');
    expect(when(ago(86_400), 'fr', now)).toBe('hier');
    expect(when(ago(30 * 86_400), 'en', now)).toBe('Apr 20, 2030');
  });

  it('say how large', () => {
    expect(size(0, 'en')).toBe('0 bytes');
    expect(size(37, 'fr')).toBe('37\u00a0octets');
    expect(size(1234, 'en')).toBe('1.2 kB');
    expect(size(75_000_000, 'en')).toBe('75 MB');
  });

  it('recognise an unencrypted address', () => {
    for (const address of ['https://a.example/x.git', 'ssh://a.example/x', 'git@a.example:x', ''])
      expect(isInsecure(address), address).toBe(false);
    for (const address of [
      'http://a.example/x.git',
      'git://a.example/x',
      '/srv/x.git',
      'C:\\x.git',
    ])
      expect(isInsecure(address), address).toBe(true);
  });
});

describe('the list of commands', () => {
  it('never holds a password', async () => {
    const folder = await temporaryDirectory();
    const commands: string[] = [];
    await commandLog.run(commands, () =>
      runGit(['ls-remote', 'https://me:hunter2@127.0.0.1:1/x.git'], {
        cwd: folder,
        okCodes: [128],
      }),
    );
    expect(commands).toHaveLength(1);
    expect(commands[0]).toContain('ls-remote');
    expect(commands[0]).not.toContain('hunter2');
  });
});
