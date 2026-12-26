import { gunzipSync, inflateRawSync } from 'node:zlib';

export interface ArchiveEntry {
  name: string;
  content: Buffer;
}

/** Above this once unpacked, an archive is not read: it cannot be vouched for. */
const MAXIMUM_TOTAL = 400 * 1024 * 1024;
const MAXIMUM_ENTRIES = 20_000;
const MAXIMUM_DEPTH = 3;

class Unreadable extends Error {}

/** Counts what is unpacked, across the archives inside of the archive. */
class Budget {
  private left = MAXIMUM_TOTAL;
  private entries = MAXIMUM_ENTRIES;

  get size(): number {
    return this.left;
  }

  take(size: number): void {
    this.left -= size;
    this.entries -= 1;
    if (this.left < 0 || this.entries < 0) throw new Unreadable('Too large.');
  }
}

const END_OF_ZIP = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function* unzip(data: Buffer, budget: Budget): Generator<ArchiveEntry> {
  let end = data.length - 22;
  while (end >= 0 && data.readUInt32LE(end) !== END_OF_ZIP) end -= 1;
  if (end < 0) throw new Unreadable('No directory.');
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  // Zip64, or an archive in several parts.
  if (count === 0xffff || at === 0xffffffff || data.readUInt16LE(end + 4) !== 0)
    throw new Unreadable('Unsupported archive.');
  for (let index = 0; index < count; index += 1) {
    if (data.readUInt32LE(at) !== CENTRAL) throw new Unreadable('Damaged directory.');
    const flags = data.readUInt16LE(at + 8);
    const method = data.readUInt16LE(at + 10);
    const packed = data.readUInt32LE(at + 20);
    const lengths = [28, 30, 32].map((offset) => data.readUInt16LE(at + offset));
    const [nameLength = 0, extraLength = 0, commentLength = 0] = lengths;
    const start = data.readUInt32LE(at + 42);
    const name = data.toString('utf8', at + 46, at + 46 + nameLength).replaceAll('\\', '/');
    at += 46 + nameLength + extraLength + commentLength;
    if ((flags & 1) !== 0) throw new Unreadable('Encrypted.');
    if (name.endsWith('/')) {
      yield { name, content: Buffer.alloc(0) };
      continue;
    }
    if (data.readUInt32LE(start) !== LOCAL) throw new Unreadable('Damaged entry.');
    const from = start + 30 + data.readUInt16LE(start + 26) + data.readUInt16LE(start + 28);
    const raw = data.subarray(from, from + packed);
    if (raw.length !== packed || (method !== 0 && method !== 8))
      throw new Unreadable('Unsupported entry.');
    const content = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: budget.size + 1 });
    budget.take(content.length);
    yield { name, content };
  }
}

const text = (field: Buffer): string => {
  const end = field.indexOf(0);
  return field.toString('utf8', 0, end === -1 ? field.length : end);
};

function* untar(data: Buffer, budget: Budget): Generator<ArchiveEntry> {
  let longName: string | undefined;
  for (let at = 0; at + 512 <= data.length;) {
    const header = data.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) return;
    const size = Number.parseInt(text(header.subarray(124, 136)).trim() || '0', 8);
    if (!isTar(header) || !Number.isSafeInteger(size) || at + 512 + size > data.length)
      throw new Unreadable('Damaged archive.');
    const type = String.fromCharCode(header[156] ?? 0);
    const content = data.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    budget.take(size);
    if (type === 'L') longName = text(content);
    else if (type === 'x') {
      const found = /\d+ path=([^\n]*)\n/.exec(content.toString('utf8'))?.[1];
      longName = found ?? longName;
    } else if (type !== 'g') {
      const prefix = text(header.subarray(345, 500));
      const name = text(header.subarray(0, 100));
      const isPosix = header.toString('latin1', 257, 263) === 'ustar\0';
      yield {
        name: longName ?? (isPosix && prefix !== '' ? `${prefix}/${name}` : name),
        // The target of a link says something too.
        content: type === '1' || type === '2' ? header.subarray(157, 257) : content,
      };
      longName = undefined;
    }
  }
}

const isZip = (data: Buffer): boolean =>
  data.length > 22 && [LOCAL, END_OF_ZIP].includes(data.readUInt32LE(0));
const isGzip = (data: Buffer): boolean => data[0] === 0x1f && data[1] === 0x8b;
const isTar = (data: Buffer): boolean => data.toString('latin1', 257, 262) === 'ustar';

const isPlain = (data: Buffer): boolean => {
  if (!data.includes(0)) return true;
  // Images are what they look like. Anything else with zeros in it may hold files.
  const start = data.toString('latin1', 0, 12);
  return /^(\x89PNG|\xff\xd8\xff|GIF8|RIFF....WEBP|\x00\x00\x01\x00)/s.test(start);
};

/** Compressed formats without any zero in them, perhaps, that nothing here can open. */
const isPacked = (data: Buffer): boolean =>
  /^(7z\xbc\xaf|Rar!|\xfd7zXZ|BZh|\x28\xb5\x2f\xfd|%PDF|\x04\x22\x4d\x18)/.test(
    data.toString('latin1', 0, 8),
  );

function walk(
  name: string,
  data: Buffer,
  budget: Budget,
  depth: number,
  visit: (entry: ArchiveEntry) => void,
): boolean {
  if (depth > MAXIMUM_DEPTH) return false;
  if (isGzip(data)) {
    const content = gunzipSync(data, { maxOutputLength: budget.size + 1 });
    budget.take(content.length);
    const inner = name.replace(/\.gz$/i, '').replace(/\.tgz$/i, '.tar');
    visit({ name: inner, content });
    return walk(inner, content, budget, depth + 1, visit);
  }
  const entries = isZip(data) ? unzip(data, budget) : isTar(data) ? untar(data, budget) : undefined;
  if (!entries) return isPlain(data) && !isPacked(data);
  let readable = true;
  for (const entry of entries) {
    const inside = { name: `${name}/${entry.name}`, content: entry.content };
    visit(inside);
    if (!walk(inside.name, inside.content, budget, depth + 1, visit)) readable = false;
  }
  return readable;
}

/**
 * Shows every file found inside of an archive (zip, tar, gzip). Returns false when something in
 * it could not be read: a program, another format, a password, or too much of it.
 */
export function lookInside(
  name: string,
  data: Buffer,
  visit: (entry: ArchiveEntry) => void,
): boolean {
  try {
    return walk(name, data, new Budget(), 0, visit);
  } catch {
    return false;
  }
}
