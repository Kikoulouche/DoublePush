/** Files that never go to the public side, whatever .gitignore says. */
export const FORBIDDEN_PATTERNS: readonly string[] = [
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.jks',
  '*.keystore',
  'id_rsa*',
  'id_ed25519*',
  '*.sqlite',
  '*.db',
  '.doublepush/',
  '.doublepush.json',
];

export const ALLOWED_NAMES: readonly string[] = ['.env.example', '.env.sample', '.env.template'];

interface Rule {
  pattern: string;
  directoryOnly: boolean;
  expression: RegExp;
}

/** The only wildcards are "*" and "?". They never cross a folder separator. */
function compile(pattern: string): Rule {
  const directoryOnly = pattern.endsWith('/');
  const name = directoryOnly ? pattern.slice(0, -1) : pattern;
  if (name === '' || /[/\\\0\r\n]/.test(name))
    throw new RangeError(`Invalid forbidden pattern: ${JSON.stringify(pattern)}`);
  const source = name
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return { pattern, directoryOnly, expression: new RegExp(`^${source}$`, 'isu') };
}

/** User additions extend the built-in list. Nothing can shorten it. */
export class DenyList {
  readonly patterns: readonly string[];
  private readonly rules: readonly Rule[];

  constructor(additions: readonly string[] = []) {
    this.patterns = [...new Set([...FORBIDDEN_PATTERNS, ...additions])];
    this.rules = this.patterns.map(compile);
  }

  /** The pattern that forbids this path, checked against every folder of the path too. */
  match(path: string): string | undefined {
    const segments = path.split('/').filter((segment) => segment !== '');
    for (const [index, segment] of segments.entries()) {
      const isFile = index === segments.length - 1;
      if (isFile && ALLOWED_NAMES.includes(segment.toLowerCase())) continue;
      const rule = this.rules.find(
        (item) => !(isFile && item.directoryOnly) && item.expression.test(segment),
      );
      if (rule) return rule.pattern;
    }
    return undefined;
  }

  /** The same list for .git/info/exclude. Git compares case on Linux, hence "[eE]". */
  toGitExclude(): string[] {
    const anyCase = (pattern: string): string =>
      pattern.replace(/\p{L}/gu, (letter) => {
        const lower = letter.toLowerCase();
        const upper = letter.toUpperCase();
        return lower === upper ? letter : `[${lower}${upper}]`;
      });
    const escape = (pattern: string): string =>
      pattern.replace(/[[\]]/g, '\\$&').replace(/^[#!]/, '\\$&');
    return [
      ...this.patterns.map((pattern) => anyCase(escape(pattern))),
      ...ALLOWED_NAMES.map((name) => `!${anyCase(name)}`),
    ];
  }
}
