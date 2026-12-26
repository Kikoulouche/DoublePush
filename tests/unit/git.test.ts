import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertAllowed, gitEnvironment } from '../../src/core/git/run';
import { assertServerUrl, repositoryIdentity } from '../../src/core/git/url';
import { redactUrls } from '../../src/core/redact';
import { projectStore } from '../../src/core/storage/projectStore';
import { configDirectory, dataDirectory } from '../../src/platform/paths';

describe('assertAllowed', () => {
  it.each([
    'push --force origin main',
    'push -f origin main',
    'push -uf origin main',
    'push --force-with-lease origin main',
    'push --mirror origin',
    'push --no-verify origin main',
    'push origin +main',
    'push -- origin +main',
    'push origin :main',
    '-c a=b push --force origin',
    'reset --hard',
    'reset --hard HEAD~1',
    'clean -fd',
    '--git-dir=x --work-tree=y clean',
    'rm file',
  ])('refuses git %s', (command) => {
    expect(() => {
      assertAllowed(command.split(' '));
    }).toThrow(/Refused/);
  });

  it.each(['push origin main', 'reset --mixed', 'rm --cached file', 'commit -F -', '--version'])(
    'accepts git %s',
    (command) => {
      expect(() => {
        assertAllowed(command.split(' '));
      }).not.toThrow();
    },
  );
});

describe('gitEnvironment', () => {
  it('drops variables that redirect Git', () => {
    process.env['GIT_DIR'] = '/elsewhere';
    process.env['GIT_TRACE'] = '1';
    try {
      const env = gitEnvironment('/a/b');
      expect(env['GIT_DIR']).toBeUndefined();
      expect(env['GIT_TRACE']).toBeUndefined();
      expect(env['GIT_CEILING_DIRECTORIES']).toBe(path.dirname('/a/b'));
    } finally {
      delete process.env['GIT_DIR'];
      delete process.env['GIT_TRACE'];
    }
  });
});

describe('server addresses', () => {
  it('accepts HTTPS and SSH only by default', () => {
    for (const url of [
      'https://forge.example/me/app.git',
      'ssh://git@forge.example:2222/me/app.git',
      'git@forge.example:me/app.git',
    ])
      expect(() => {
        assertServerUrl(url);
      }, url).not.toThrow();
    for (const url of ['http://forge.example/me/app', '/srv/app.git', 'C:\\srv\\app.git'])
      expect(() => {
        assertServerUrl(url);
      }, url).toThrow();
    expect(() => {
      assertServerUrl('http://localhost:3000/me/app', { allowInsecure: true });
    }).not.toThrow();
  });

  it('refuses credentials, options and remote helpers', () => {
    for (const url of [
      'https://me:pw@forge.example/app',
      'https://token@forge.example/app',
      '--upload-pack=x',
      'ext::sh -c x',
      'ext::x',
      '',
    ])
      expect(() => {
        assertServerUrl(url, { allowInsecure: true });
      }, url).toThrow();
  });

  it('recognises the same repository through several protocols', () => {
    const same = [
      'https://forge.example/Me/App.git',
      'ssh://git@forge.example:2222/me/app',
      'git@forge.example:me/app.git',
      'https://forge.example/me/app/',
    ].map((url) => repositoryIdentity(url, '/base'));
    expect(new Set(same).size).toBe(1);
    expect(repositoryIdentity('https://github.com/me/app', '/base')).not.toBe(same[0]);
  });
});

describe('redactUrls', () => {
  it('hides credentials', () => {
    const text = redactUrls('fatal: https://me:hunter22@forge.example/app failed');
    expect(text).not.toContain('hunter22');
    expect(text).not.toContain('me:');
    expect(redactUrls('ssh://git@forge.example/app')).toBe('ssh://git@forge.example/app');
  });
});

describe('folders', () => {
  it('follows the conventions of each system', () => {
    const linux = { platform: 'linux', home: '/home/u', env: {} } as const;
    expect(dataDirectory(linux)).toBe('/home/u/.local/share/doublepush');
    expect(configDirectory({ ...linux, env: { XDG_CONFIG_HOME: '/cfg' } })).toBe('/cfg/doublepush');
    expect(dataDirectory({ ...linux, env: { XDG_DATA_HOME: 'relative' } })).toBe(
      '/home/u/.local/share/doublepush',
    );
    const windows = { platform: 'win32', home: 'C:\\Users\\u', env: {} } as const;
    expect(dataDirectory(windows)).toBe('C:\\Users\\u\\AppData\\Local\\DoublePush');
  });

  it('refuses identifiers that are paths', () => {
    expect(() => projectStore('/data', '../other')).toThrow();
  });
});
