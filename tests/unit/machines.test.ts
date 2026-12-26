import { describe, expect, it } from 'vitest';
import {
  assertSafeNames,
  foldCase,
  impossibleNames,
  isPossibleOnWindows,
  sameNames,
} from '../../src/core/projects/names';
import { mergeEnv, parseEnv } from '../../src/core/sync/envMerge';

const text = (content: string): Buffer => Buffer.from(content);
const merge = (
  base: string,
  mine: string,
  theirs: string,
): NonNullable<ReturnType<typeof mergeEnv>> => {
  const result = mergeEnv(text(base), text(mine), text(theirs));
  if (!result) throw new Error('not comparable');
  return result;
};

describe('names', () => {
  it('knows what Windows cannot hold', () => {
    for (const name of [
      'aux',
      'src/con.txt',
      'a:b',
      'end.',
      'end ',
      'x/NUL',
      'com1.log',
      'a?',
      'tab\t',
    ])
      expect(isPossibleOnWindows(name), name).toBe(false);
    for (const name of ['auxiliary', 'console.log', '.env', 'a/b c.txt', 'com10', 'été'])
      expect(isPossibleOnWindows(name), name).toBe(true);
  });

  it('finds names that differ by case or by the encoding of accents only', () => {
    expect(sameNames(['Readme', 'README', 'src/a', 'other'], foldCase)).toEqual([
      ['Readme', 'README'],
    ]);
    expect(sameNames(['Src/a', 'src/b'], foldCase)).toEqual([['Src', 'src']]);
    expect(sameNames(['é'.normalize('NFC'), 'é'.normalize('NFD')], foldCase)).toHaveLength(1);
    expect(sameNames(['a/x', 'a/y', 'b/x'], foldCase)).toEqual([]);
  });

  it('leaves out one of two names Windows would mix up', () => {
    expect(impossibleNames(['A.txt', 'a.txt', 'aux', 'ok'], 'win32')).toEqual(['aux', 'a.txt']);
    expect(impossibleNames(['A.txt', 'a.txt', 'aux'], 'linux')).toEqual([]);
  });

  it('refuses every way of writing .git', () => {
    for (const name of [
      '.git/config',
      'a/.GIT/hooks',
      'GIT~1/x',
      '.git /x',
      '.git::$DATA',
      '..\\x',
    ])
      expect(() => {
        assertSafeNames([name]);
      }, name).toThrow('dangerous');
    assertSafeNames(['.gitignore', '.github/x', 'git', 'a..b', '...']);
  });
});

describe('comparing .env files', () => {
  it('reads quotes, comments and values over several lines', () => {
    const file = parseEnv(
      text('# note\nexport A="1\n2"\nB=\'x\'\n\nC=a \\" b\nD="say \\"hi\\""\n'),
    );
    expect(file?.segments.map(({ key }) => key)).toEqual([
      undefined,
      'A',
      'B',
      undefined,
      'C',
      'D',
    ]);
    expect(file?.segments[1]?.text).toBe('export A="1\n2"');
    // A quote that never ends concerns its own line only.
    expect(parseEnv(text('A="open\nB=2\n'))?.segments).toHaveLength(2);
  });

  it('gives up on what it does not understand', () => {
    expect(parseEnv(text('A=1\nA=2\n'))).toBeUndefined();
    expect(parseEnv(Buffer.from([0x41, 0x3d, 0xff]))).toBeUndefined();
    expect(parseEnv(text('A=\0'))).toBeUndefined();
  });

  it('decides alone when one side only changed a key', () => {
    const result = merge('A=1\nB=1\nC=1\n', 'A=2\nB=1\nC=1\n', 'A=1\nB=3\nD=4\n');
    expect(result.conflicts).toEqual([]);
    expect(result.build({}).toString()).toBe('A=2\nB=3\nD=4\n');
  });

  it('asks for a key changed here and deleted there', () => {
    const result = merge('A=1\n', 'A=2\n', '');
    expect(result.conflicts).toEqual(['A']);
    expect(result.valueOf('mine', 'A')).toBe('2');
    expect(result.valueOf('theirs', 'A')).toBeUndefined();
    expect(result.build({ A: 'theirs' }).toString()).toBe('');
    expect(result.build({ A: 'mine' }).toString()).toBe('A=2\n');
  });

  it('keeps the line endings and the comments of this machine', () => {
    const result = merge('# a\r\nA=1\r\n', '# a\r\nA=1\r\nB=2\r\n', '# a\n# new\nA=5\n');
    expect(result.conflicts).toEqual([]);
    expect(result.build({}).toString()).toBe('# a\r\nA=5\r\nB=2\r\n# new\r\n');
  });

  it('is not fooled by the names of JavaScript objects', () => {
    const result = merge('', '__proto__=1\nconstructor=1\n', '__proto__=2\nconstructor=2\n');
    expect(result.conflicts).toEqual(['__proto__', 'constructor']);
  });
});
