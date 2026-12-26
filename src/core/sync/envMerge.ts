/** Compares .env files key by key, which is how people think of them. */

interface Segment {
  /** undefined: a comment, or an empty line. */
  key: string | undefined;
  /** The whole text, over several lines when the value is between quotes. */
  text: string;
}

export interface EnvFile {
  bom: boolean;
  eol: '\n' | '\r\n';
  segments: Segment[];
}

const ASSIGNMENT = /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*(.*)$/;

/** undefined: not a text file, or one where a key appears twice. */
export function parseEnv(content: Buffer): EnvFile | undefined {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
  } catch {
    return undefined;
  }
  if (text.includes('\0')) return undefined;
  const bom = text.startsWith('\uFEFF');
  if (bom) text = text.slice(1);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();

  const segments: Segment[] = [];
  const keys = new Set<string>();
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? '';
    const [, key, value = ''] = ASSIGNMENT.exec(line) ?? [];
    if (key === undefined) {
      segments.push({ key: undefined, text: line });
      continue;
    }
    if (keys.has(key)) return undefined;
    keys.add(key);
    let end = at;
    const quote = /^["'`]/.exec(value)?.[0];
    if (quote !== undefined && !closes(value.slice(1), quote)) {
      const last = lines.findIndex((next, index) => index > at && closes(next, quote));
      if (last !== -1) end = last;
    }
    segments.push({ key, text: lines.slice(at, end + 1).join('\n') });
    at = end;
  }
  return { bom, eol, segments };
}

/** Whether a quote that is not escaped ends the value on this line. */
function closes(text: string, quote: string): boolean {
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    const slashes = /\\*$/.exec(text.slice(0, at))?.[0].length ?? 0;
    if (quote !== '"' || slashes % 2 === 0) return true;
  }
  return false;
}

export type Pick = 'mine' | 'theirs';

export interface EnvMerge {
  /** Keys that both sides changed, each in its own way. */
  conflicts: string[];
  valueOf: (side: Pick, key: string) => string | undefined;
  build: (choices: Readonly<Record<string, Pick>>) => Buffer;
}

const same = (a: string | undefined, b: string | undefined): boolean => a?.trim() === b?.trim();

/** undefined: these files cannot be compared key by key. */
export function mergeEnv(
  base: Buffer | undefined,
  mine: Buffer,
  theirs: Buffer,
): EnvMerge | undefined {
  const files = [base ?? Buffer.alloc(0), mine, theirs].map(parseEnv);
  const [before, ours, others] = files;
  if (!before || !ours || !others) return undefined;
  const texts = (file: EnvFile): Map<string, string> =>
    new Map(file.segments.flatMap(({ key, text }) => (key === undefined ? [] : [[key, text]])));
  const [b, m, t] = [texts(before), texts(ours), texts(others)];

  const automatic = new Map<string, Pick>();
  const conflicts: string[] = [];
  for (const key of new Set([...m.keys(), ...t.keys(), ...b.keys()])) {
    const [was, mineNow, theirsNow] = [b.get(key), m.get(key), t.get(key)];
    if (same(mineNow, theirsNow) || same(theirsNow, was)) automatic.set(key, 'mine');
    else if (same(mineNow, was)) automatic.set(key, 'theirs');
    else conflicts.push(key);
  }

  const loose = (file: EnvFile): Set<string> =>
    new Set(file.segments.filter(({ key }) => key === undefined).map(({ text }) => text.trim()));
  const knownNotes = new Set([...loose(before), ...loose(ours), '']);

  return {
    conflicts,
    valueOf: (side, key) => {
      const text = (side === 'mine' ? m : t).get(key);
      return text === undefined ? undefined : (/=[ \t]*([^]*)$/.exec(text)?.[1] ?? '');
    },
    build: (choices) => {
      const pick = (key: string): Pick => automatic.get(key) ?? choices[key] ?? 'mine';
      const result: string[] = [];
      for (const { key, text } of ours.segments) {
        const chosen = key === undefined || pick(key) === 'mine' ? text : t.get(key);
        if (chosen !== undefined) result.push(chosen);
      }
      // What only the other side has: new keys, with the comments written around them.
      for (const { key, text } of others.segments)
        if (
          key === undefined ? !knownNotes.has(text.trim()) : !m.has(key) && pick(key) === 'theirs'
        )
          result.push(text);
      const whole = result.map((text) => `${text}\n`).join('');
      return Buffer.from((ours.bom ? '\uFEFF' : '') + whole.replaceAll('\n', ours.eol));
    },
  };
}
