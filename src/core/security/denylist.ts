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

const MAXIMUM_ADDITION = 100;

/**
 * Whether a user may add this name. At most three "*": more of them, tried on a long name, could
 * take forever. A pattern without any letter would close the public side to everything.
 */
export const isForbiddenPattern = (pattern: string): boolean =>
  pattern.length <= MAXIMUM_ADDITION &&
  pattern === pattern.trim() &&
  /[\p{L}\p{N}]/u.test(pattern) &&
  !/[\\\p{Cc}]|\/./u.test(pattern) &&
  !pattern.startsWith('/') &&
  pattern.split('*').length <= 4;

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
  /** What was added to the built-in list. */
  readonly additions: readonly string[];
  private readonly builtIn: readonly Rule[];
  private readonly added: readonly Rule[];

  constructor(additions: readonly string[] = []) {
    this.additions = [...new Set(additions)].filter((item) => !FORBIDDEN_PATTERNS.includes(item));
    this.builtIn = FORBIDDEN_PATTERNS.map(compile);
    this.added = this.additions.map(compile);
  }

  get patterns(): readonly string[] {
    return [...FORBIDDEN_PATTERNS, ...this.additions];
  }

  /** A longer list. There is no way to get a shorter one. */
  with(additions: readonly string[]): DenyList {
    return additions.length === 0 ? this : new DenyList([...this.additions, ...additions]);
  }

  /** The pattern that forbids this path, checked against every folder of the path too. */
  match(path: string): string | undefined {
    const segments = path.split('/').filter((segment) => segment !== '');
    for (const [index, segment] of segments.entries()) {
      const isFile = index === segments.length - 1;
      // The exceptions are to the built-in list, not to what the user added.
      const isAllowed = isFile && ALLOWED_NAMES.includes(segment.toLowerCase());
      const rule = [...(isAllowed ? [] : this.builtIn), ...this.added].find(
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
    const line = (pattern: string): string => anyCase(escape(pattern));
    return [
      ...FORBIDDEN_PATTERNS.map(line),
      ...ALLOWED_NAMES.map((name) => `!${anyCase(name)}`),
      ...this.additions.map(line),
    ];
  }
}
