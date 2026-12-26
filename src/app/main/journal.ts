import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { privateDirectory, readJson, writeJson } from '../../core/storage/files';
import type { JournalEntry } from '../shared/contract';

const KEPT = 300;
const COMMANDS_KEPT = 100;

const schema = z.strictObject({
  version: z.literal(1),
  /** Written by us, and shown as text only. */
  entries: z.array(z.custom<JournalEntry>((value) => typeof value === 'object' && value !== null)),
});

/** What DoublePush did, for the user. Every text is cleaned of secrets before it gets here. */
export class Journal {
  private readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dataDirectory: string) {
    this.file = path.join(dataDirectory, 'journal.json');
  }

  /** Most recent first. */
  async list(): Promise<JournalEntry[]> {
    return (await readJson(this.file, schema))?.entries ?? [];
  }

  add(entry: Omit<JournalEntry, 'id' | 'at'>): Promise<void> {
    return this.change(async () => [
      {
        ...entry,
        id: randomUUID(),
        at: new Date().toISOString(),
        commands: entry.commands.slice(0, COMMANDS_KEPT),
      },
      ...(await this.list().catch(() => [])).slice(0, KEPT - 1),
    ]);
  }

  clear(): Promise<void> {
    return this.change(() => Promise.resolve([]));
  }

  private change(entries: () => Promise<JournalEntry[]>): Promise<void> {
    const next = this.queue.then(async () => {
      await privateDirectory(path.dirname(this.file));
      await writeJson(this.file, { version: 1, entries: await entries() });
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}
