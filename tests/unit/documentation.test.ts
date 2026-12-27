import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseTheme } from '../../src/app/shared/schema';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const documents = async (): Promise<string[]> => [
  ...(await readdir(ROOT)).filter((name) => name.endsWith('.md') && !name.startsWith('PROMPT')),
  ...(await readdir(path.join(ROOT, 'docs'), { recursive: true }))
    .filter((name) => name.endsWith('.md'))
    .map((name) => path.join('docs', name)),
];

describe('the documents', () => {
  it('only lead to files that exist', async () => {
    const missing: string[] = [];
    for (const document of await documents()) {
      const text = await readFile(path.join(ROOT, document), 'utf8');
      const links = [...text.matchAll(/\]\(([^)\s]+)\)|(?:src|srcset|href)="([^"]+)"/g)]
        .map(([, markdown, html]) => markdown ?? html ?? '')
        .filter((link) => !/^(?:https?:|#)/.test(link));
      for (const link of links) {
        const target = path.join(ROOT, path.dirname(document), link.replace(/#.*/, ''));
        if (
          await access(target).then(
            () => false,
            () => true,
          )
        )
          missing.push(`${document}: ${link}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('give a theme that can be imported', async () => {
    for (const document of ['docs/en/themes.md', 'docs/fr/themes.md']) {
      const text = await readFile(path.join(ROOT, document), 'utf8');
      const example = /```json\n([^`]+)```/.exec(text)?.[1] ?? '';
      expect(parseTheme(example), document).toBeDefined();
    }
  });

  it('describe the current version', async () => {
    const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(await readFile(path.join(ROOT, 'CHANGELOG.md'), 'utf8')).toContain(
      `\n## [${version}]\n`,
    );
  });
});
