export type Barrier = 'forbidden-file' | 'tracked-but-ignored' | 'secret-content';

export type Place =
  | { kind: 'file'; path: string; line?: number; commit?: string }
  | { kind: 'path'; path: string; commit?: string }
  | { kind: 'commit-message'; line: number; commit?: string }
  | { kind: 'tag'; name: string; line: number }
  | { kind: 'ref'; name: string }
  | { kind: 'release-notes'; line: number };

/** Why something cannot go public. Contains no secret: it can be shown and logged. */
export interface Finding {
  barrier: Barrier;
  rule: string;
  place: Place;
  /** The .env key a leaked value belongs to. */
  source?: string;
  /** Identifies this exact content at this exact place, for "false alarm". */
  fingerprint: string;
}

export interface CheckResult {
  /** What blocks. The public side may only receive something when this is empty. */
  blocking: Finding[];
  /** What the user accepted before, one by one. */
  accepted: Finding[];
}
