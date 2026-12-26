import { describe, expect, it } from 'vitest';
import { DenyList } from '../../src/core/security/denylist';
import { isBanal, isEnvFile, parseEnvValues } from '../../src/core/security/envValues';
import { formatFindings } from '../../src/core/security/report';
import { SecretScanner } from '../../src/core/security/scanner';
import { FAKE } from '../helpers/secrets';

describe('DenyList', () => {
  const deny = new DenyList(['*.secret']);

  it.each([
    '.env',
    '.ENV',
    'backend/.Env',
    '.env.local',
    '.env.example.local',
    'certs/server.PEM',
    'id_rsa',
    'home/id_ed25519.pub',
    'data/app.sqlite',
    '.doublepush/base/dump.sql',
    '.DoublePush.json',
    '.env/notes.txt',
    'my.secret',
  ])('forbids %s', (file) => {
    expect(deny.match(file)).toBeDefined();
  });

  it.each([
    '.env.example',
    'backend/.ENV.Sample',
    '.env.template',
    'src/environment.ts',
    'keyboard.js',
    'docs/database.md',
    'src/[id]/page.tsx',
  ])('allows %s', (file) => {
    expect(deny.match(file)).toBeUndefined();
  });

  it('cannot be shortened by additions', () => {
    expect(new DenyList(['!.env']).match('.env')).toBe('.env');
    expect(() => new DenyList(['a/b'])).toThrow(RangeError);
    expect(() => new DenyList(['a\n!.env'])).toThrow(RangeError);
  });
});

describe('.env values', () => {
  const values = (text: string | Buffer): string[] =>
    parseEnvValues(Buffer.from(text), '.env').map((item) => item.value);

  it('reads the usual dialects', () => {
    expect(values('A=plain-value-1\r\nexport B="quoted value"\nC = \'single value\'\n')).toEqual([
      'plain-value-1',
      'quoted value',
      'single value',
    ]);
    expect(values('A=secret-value # comment')).toContain('secret-value');
    expect(values('A=p4ss#word-9')).toContain('p4ss#word-9');
    expect(values('YAML: yaml-value-1')).toEqual(['yaml-value-1']);
  });

  it('keeps former values that are commented out, but not prose', () => {
    expect(values('# OLD_KEY=former-secret-1\n# note = something long here')).toEqual([
      'former-secret-1',
    ]);
  });

  it('reads several lines, UTF-16 and a byte order mark', () => {
    const key = 'MIIEvQIBADANBgkqhkiG';
    expect(values(`K="first line\n${key}\nend"`)).toContain(key);
    expect(values(`K="first\\n${key}\\nend"`)).toContain(key);
    expect(values(Buffer.from('\uFEFFA=powershell-value', 'utf16le'))).toEqual([
      'powershell-value',
    ]);
    expect(values('\uFEFFA=with-a-bom-1')).toEqual(['with-a-bom-1']);
  });

  it('takes the password out of a connection string', () => {
    expect(values(`DATABASE_URL=${FAKE.connection}`)).toEqual([FAKE.connection, 'S3cure-pw-77']);
  });

  it('ignores short and banal values', () => {
    for (const value of [
      'short',
      'production',
      'http://localhost:3000',
      '127.0.0.1:5432',
      '${OTHER_VARIABLE}',
      'Europe/Paris',
      '********',
    ])
      expect(isBanal(value), value).toBe(true);
    expect(isBanal(FAKE.envValue)).toBe(false);
    expect(isBanal('https://hooks.example.invalid/T0/B0')).toBe(false);
  });

  it('recognises the files', () => {
    expect(['.env', '.ENV.local', 'prod.env'].every(isEnvFile)).toBe(true);
    expect(['.env.example', 'environment', 'env.ts'].some(isEnvFile)).toBe(false);
  });
});

describe('SecretScanner', () => {
  const scanner = new SecretScanner([{ key: 'API_SECRET', file: '.env', value: FAKE.envValue }]);
  const rules = (text: string | Buffer): string[] =>
    scanner.scan(Buffer.from(text)).map((hit) => hit.rule);

  it.each([
    ['github-token', FAKE.github],
    ['aws-key-id', FAKE.aws],
    ['stripe-key', FAKE.stripe],
    ['openai-key', FAKE.openai],
    ['private-key', FAKE.privateKey],
    ['connection-string', FAKE.connection],
    ['env-value', FAKE.envValue],
  ])('finds a %s', (rule, secret) => {
    expect(rules(`const x = "${secret}";`)).toEqual([rule]);
    expect(rules(Buffer.from(`x=${secret}\n`, 'utf16le')), 'in UTF-16').toEqual([rule]);
  });

  it('finds the encoded forms of a value', () => {
    expect(rules(Buffer.from(FAKE.envValue).toString('base64'))).toEqual(['env-value']);
    const odd = new SecretScanner([{ key: 'K', file: '.env', value: 'p@ss "word" é1' }]);
    expect(odd.scanText(encodeURIComponent('p@ss "word" é1'))).toHaveLength(1);
    expect(odd.scanText(JSON.stringify('p@ss "word" é1'))).toHaveLength(1);
  });

  it('gives the line', () => {
    expect(scanner.scanText(`a\nb\n${FAKE.github}`)[0]?.line).toBe(3);
  });

  it('leaves ordinary code alone', () => {
    for (const text of [
      'postgres://user:password@host/db',
      'postgres://user:${DB_PASSWORD}@host/db',
      'https://example.com:8080/path?mail=a@b.c',
      '.sk-loading-indicator-wrapper-large {}',
      'git@github.com:owner/repo.git',
      'const task-list = "risk-assessment-of-the-project"',
    ])
      expect(rules(text), text).toEqual([]);
  });

  it('masks secrets in a text', () => {
    const masked = scanner.mask(`dir-${FAKE.envValue}/${FAKE.github}.txt`);
    expect(masked).not.toContain(FAKE.envValue);
    expect(masked).not.toContain(FAKE.github);
  });
});

describe('formatFindings', () => {
  it('removes control characters from names', () => {
    const report = formatFindings(
      [
        {
          barrier: 'forbidden-file',
          rule: '*.key',
          place: { kind: 'file', path: 'a\u001B[2J.key' },
          fingerprint: '',
        },
      ],
      'fr',
    );
    expect(report).not.toContain('\u001B');
    expect(report).toContain('fichier interdit côté public');
  });
});
