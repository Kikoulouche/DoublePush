import { createHmac, randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { privateDirectory, readJson, writeJson } from '../storage/files';
import type { CheckResult, Finding, Place } from './findings';

const schema = z.strictObject({
  version: z.literal(1),
  /** Local and random: a fingerprint cannot be used to guess a secret. */
  key: z.string().regex(/^[0-9a-f]{64}$/),
  accepted: z.array(
    z.strictObject({
      fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
      rule: z.string(),
      at: z.string(),
    }),
  ),
});

function placeKey(place: Place): string {
  switch (place.kind) {
    case 'file':
    case 'path':
      return `${place.kind}\0${place.path}`;
    case 'tag':
    case 'ref':
      return `${place.kind}\0${place.name}`;
    case 'commit-message':
    case 'release-notes':
      return place.kind;
  }
}

/**
 * The false alarms the user accepted. Each one covers a single content at a single place:
 * there is no way to express "ignore this rule" or "ignore this file".
 */
export class Allowances {
  private file: string | undefined;
  private data: z.infer<typeof schema>;

  private constructor(file: string | undefined, data: z.infer<typeof schema>) {
    this.file = file;
    this.data = data;
  }

  static async load(file: string): Promise<Allowances> {
    const stored = await readJson(file, schema);
    if (stored) return new Allowances(file, stored);
    const created = new Allowances(file, {
      version: 1,
      key: randomBytes(32).toString('hex'),
      accepted: [],
    });
    await created.save();
    return created;
  }

  /** Kept in memory while a folder is only being looked at. */
  static temporary(): Allowances {
    return new Allowances(undefined, {
      version: 1,
      key: randomBytes(32).toString('hex'),
      accepted: [],
    });
  }

  /** Attaches temporary allowances to the project that is being added. */
  async saveTo(file: string): Promise<void> {
    this.file = file;
    await this.save();
  }

  fingerprint(rule: string, place: Place, content: string | Buffer): string {
    return createHmac('sha256', Buffer.from(this.data.key, 'hex'))
      .update(`${rule}\0${placeKey(place)}\0`)
      .update(content)
      .digest('hex');
  }

  async accept(finding: Finding): Promise<void> {
    if (this.isAccepted(finding)) return;
    const entry = {
      fingerprint: finding.fingerprint,
      rule: finding.rule,
      at: new Date().toISOString(),
    };
    this.data = { ...this.data, accepted: [...this.data.accepted, entry] };
    await this.save();
  }

  /** What was accepted, without what it was about: only its fingerprint is kept. */
  list(): readonly { fingerprint: string; rule: string; at: string }[] {
    return this.data.accepted;
  }

  async revoke(fingerprint: string): Promise<void> {
    const accepted = this.data.accepted.filter((item) => item.fingerprint !== fingerprint);
    this.data = { ...this.data, accepted };
    await this.save();
  }

  sort(findings: Iterable<Finding>): CheckResult {
    const result: CheckResult = { blocking: [], accepted: [] };
    const seen = new Set<string>();
    for (const finding of findings) {
      if (seen.has(finding.fingerprint)) continue;
      seen.add(finding.fingerprint);
      (this.isAccepted(finding) ? result.accepted : result.blocking).push(finding);
    }
    return result;
  }

  private isAccepted(finding: Finding): boolean {
    return this.data.accepted.some((item) => item.fingerprint === finding.fingerprint);
  }

  private async save(): Promise<void> {
    if (this.file === undefined) return;
    await privateDirectory(path.dirname(this.file));
    await writeJson(this.file, this.data);
  }
}
