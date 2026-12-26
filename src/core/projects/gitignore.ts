import { readdir } from 'node:fs/promises';

interface Kind {
  id: string;
  matches: (name: string) => boolean;
  lines: readonly string[];
}

const named =
  (...names: string[]) =>
  (name: string): boolean =>
    names.includes(name.toLowerCase());
const ending =
  (...endings: string[]) =>
  (name: string): boolean =>
    endings.some((end) => name.toLowerCase().endsWith(end));

const KINDS: readonly Kind[] = [
  {
    id: 'node',
    matches: named('package.json', 'deno.json'),
    lines: ['node_modules/', 'dist/', 'build/', '.next/', '.vite/', '.expo/', 'coverage/', '*.log'],
  },
  {
    id: 'python',
    matches: (name) =>
      named('requirements.txt', 'pyproject.toml', 'setup.py', 'pipfile')(name) ||
      ending('.py')(name),
    lines: ['__pycache__/', '*.py[cod]', '.venv/', 'venv/', '.pytest_cache/', '.ruff_cache/'],
  },
  {
    id: 'php',
    matches: named('composer.json'),
    lines: ['vendor/', '.phpunit.result.cache', 'storage/*.key'],
  },
  { id: 'rust', matches: named('cargo.toml'), lines: ['target/'] },
  { id: 'go', matches: named('go.mod'), lines: ['*.test', '*.out', 'bin/'] },
  {
    id: 'java',
    matches: named('pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle'),
    lines: ['target/', 'build/', '.gradle/', '*.class', 'local.properties'],
  },
  {
    id: 'dotnet',
    matches: ending('.sln', '.slnx', '.csproj', '.fsproj', '.vbproj'),
    lines: ['bin/', 'obj/', '.vs/', '*.user'],
  },
  {
    id: 'ruby',
    matches: named('gemfile'),
    lines: ['.bundle/', 'vendor/bundle/', 'log/', 'tmp/', 'config/master.key'],
  },
  {
    id: 'flutter',
    matches: named('pubspec.yaml'),
    lines: ['.dart_tool/', 'build/', '.flutter-plugins-dependencies'],
  },
];

const PRIVATE = [
  '.env',
  '.env.*',
  '!.env.example',
  '!.env.sample',
  '!.env.template',
  '*.pem',
  '*.key',
  '*.sqlite',
  '*.db',
  '.doublepush/',
  '.doublepush.json',
];

const SYSTEM = ['.DS_Store', 'Thumbs.db', 'desktop.ini', '.directory'];

export interface GitignoreSuggestion {
  kinds: string[];
  text: string;
}

/** A starting point for a project without .gitignore, from the files at its root. */
export async function suggestGitignore(root: string): Promise<GitignoreSuggestion> {
  const names = await readdir(root);
  const found = KINDS.filter((kind) => names.some(kind.matches));
  const seen = new Set<string>();
  const section = (title: string, lines: readonly string[]): string[] => {
    const fresh = lines.filter((line) => !seen.has(line));
    for (const line of fresh) seen.add(line);
    return fresh.length === 0 ? [] : [`# ${title}`, ...fresh, ''];
  };
  const text = [
    ...section('Private files', PRIVATE),
    ...found.flatMap((kind) => section(kind.id, kind.lines)),
    ...section('System files', SYSTEM),
  ];
  return { kinds: found.map((kind) => kind.id), text: text.join('\n') };
}
