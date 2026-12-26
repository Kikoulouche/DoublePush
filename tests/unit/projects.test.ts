import { describe, expect, it } from 'vitest';
import { withoutCredentials } from '../../src/core/git/url';
import { parseProjectFile } from '../../src/core/projects/projectFile';

const valid = {
  version: 1,
  name: 'Shop',
  publicUrl: 'https://forge.example/me/shop.git',
  branch: 'feature/new-page',
  exclusions: ['node_modules/'],
  forbidden: ['*.secret'],
};

describe('.doublepush.json', () => {
  it('is read when it is valid', () => {
    expect(parseProjectFile(JSON.stringify(valid))).toEqual(valid);
    expect(parseProjectFile(JSON.stringify({ ...valid, publicUrl: null }))).toBeDefined();
  });

  it.each([
    ['a command', { ...valid, afterPush: 'rm -rf /' }],
    ['a disabled protection', { ...valid, protections: false }],
    ['a program as address', { ...valid, publicUrl: 'ext::sh -c touch% /tmp/x' }],
    ['an option as address', { ...valid, publicUrl: '--upload-pack=touch /tmp/x' }],
    ['a password in the address', { ...valid, publicUrl: 'https://a:b@forge.example/x' }],
    ['a local folder', { ...valid, publicUrl: '/etc' }],
    ['an option as branch', { ...valid, branch: '--force' }],
    ['a branch that leaves its folder', { ...valid, branch: 'a/../../b' }],
    ['several lines in an exclusion', { ...valid, exclusions: ['a\n!.env'] }],
    ['another version', { ...valid, version: 2 }],
    ['a list', [valid]],
  ])('is refused with %s', (_, content) => {
    expect(parseProjectFile(JSON.stringify(content))).toBeUndefined();
  });

  it('is refused when it is not JSON, or is huge', () => {
    expect(parseProjectFile('{')).toBeUndefined();
    expect(
      parseProjectFile(JSON.stringify({ ...valid, name: 'x'.repeat(200_000) })),
    ).toBeUndefined();
  });
});

describe('withoutCredentials', () => {
  it('only changes web addresses that hold some', () => {
    expect(withoutCredentials('https://me:pw@forge.example/a.git')).toBe(
      'https://forge.example/a.git',
    );
    expect(withoutCredentials('git@forge.example:me/a.git')).toBe('git@forge.example:me/a.git');
  });
});
