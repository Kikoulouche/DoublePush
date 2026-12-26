import type { SecretValue } from './envValues';
import { SECRET_PATTERNS } from './patterns';
import { MASK } from '../redact';

export interface Hit {
  rule: string;
  line: number;
  /** Never leaves the security module: findings only carry a fingerprint of it. */
  secret: string;
  /** For a value found in a .env: which key of which file. */
  source?: string;
}

interface Needle {
  bytes: Buffer;
  item: SecretValue;
}

function lineAt(content: Buffer, offset: number): number {
  let line = 1;
  for (let at = content.indexOf(10); at !== -1 && at < offset; at = content.indexOf(10, at + 1))
    line += 1;
  return line;
}

function withoutZeros(content: Buffer): Buffer {
  const result = Buffer.allocUnsafe(content.length);
  let length = 0;
  for (const byte of content) if (byte !== 0) result[length++] = byte;
  return result.subarray(0, length);
}

/** Looks for known kinds of secrets, and for the values of the local .env files. */
export class SecretScanner {
  private readonly needles: readonly Needle[];
  private readonly values: readonly SecretValue[];

  constructor(values: readonly SecretValue[]) {
    this.values = values;
    this.needles = values.flatMap((item) => {
      const crlf = item.value.replace(/\n/g, '\r\n');
      const forms = new Set([
        item.value,
        crlf,
        JSON.stringify(item.value).slice(1, -1),
        encodeURIComponent(item.value.toWellFormed()),
        Buffer.from(item.value).toString('base64').replace(/=+$/, ''),
      ]);
      return Array.from(forms, (form) => ({ bytes: Buffer.from(form), item }));
    });
  }

  scan(content: Buffer): Hit[] {
    const hits = this.scanBytes(content);
    // UTF-16 text is ASCII with zeros in between. Removing them makes it readable.
    if (content.includes(0)) hits.push(...this.scanBytes(withoutZeros(content)));
    const seen = new Set<string>();
    return hits.filter((hit) => {
      const key = `${hit.rule}\0${hit.secret}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  scanText(text: string): Hit[] {
    return this.scan(Buffer.from(text));
  }

  /** Hides every known secret of a text, a path for instance, before it is shown. */
  mask(text: string): string {
    let safe = text;
    for (const hit of this.scanText(text)) safe = safe.replaceAll(hit.secret, MASK);
    for (const { value } of this.values) safe = safe.replaceAll(value, MASK);
    return safe;
  }

  private scanBytes(input: Uint8Array): Hit[] {
    const content = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    const hits: Hit[] = [];
    // One character per byte: offsets are the same, and binary files can be searched too.
    const text = content.toString('latin1');
    for (const { id, expression, accept } of SECRET_PATTERNS)
      for (const match of text.matchAll(expression)) {
        const secret = match[1] ?? match[0];
        if (!accept || accept(secret))
          hits.push({ rule: id, line: lineAt(content, match.index), secret });
      }
    for (const { bytes, item } of this.needles) {
      const at = content.indexOf(bytes);
      if (at !== -1)
        hits.push({
          rule: 'env-value',
          line: lineAt(content, at),
          secret: item.value,
          source: `${item.key} (${item.file})`,
        });
    }
    return hits;
  }
}
