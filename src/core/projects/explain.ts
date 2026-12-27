import path from 'node:path';
import { splitNul } from '../git/run';
import { DoublePushError } from '../errors';
import { isInside, realLocation } from '../storage/files';
import { isExport } from '../database/place';
import type { Project } from './project';

/** Where a file goes, and what decides it. It does not have to exist. */
export interface Explanation {
  path: string;
  private: {
    goes: boolean;
    reason:
      | 'everything'
      /** An exclusion covers it, but the public side has it: the private one keeps it too. */
      | 'also-public'
      | 'excluded'
      | 'git-folder'
      | 'own-folder';
    rule: string | null;
  };
  /** null: the project has no public side. */
  public: {
    goes: boolean;
    reason: 'allowed' | 'forbidden' | 'gitignore' | 'git-folder';
    /** The pattern that decides. */
    rule: string | null;
    /** For .gitignore: the file and the line of the rule. */
    source: string | null;
    /** It is already in the public repository, although a rule covers it: sending is blocked. */
    blocks: boolean;
  } | null;
}

/** The path of a file inside of a project, with "/" as in Git. */
export function insideProject(root: string, file: string): string {
  const full = path.resolve(root, file.trim());
  const relative = path.relative(root, full).split(path.sep).join('/');
  if (file.trim() === '' || relative === '' || !isInside(root, full) || /\p{Cc}/u.test(relative))
    throw new DoublePushError('invalid-input', 'This file is not in the project.');
  return relative;
}

export async function explainFile(project: Project, file: string): Promise<Explanation> {
  const { repo, complete, record, deny } = project;
  // A full path may go through a link, or a short name of Windows.
  const asked = file.trim();
  const isElsewhere = path.isAbsolute(asked) && !isInside(repo.root, path.resolve(asked));
  const name = insideProject(repo.root, isElsewhere ? await realLocation(asked) : asked);
  const hasPublic = record.publicRemote !== null;
  const segments = name.toLowerCase().split('/');
  if (segments.includes('.git'))
    return {
      path: name,
      private: { goes: false, reason: 'git-folder', rule: null },
      public: hasPublic
        ? { goes: false, reason: 'git-folder', rule: null, source: null, blocks: false }
        : null,
    };

  const tracked = new Set(await repo.trackedPaths()).has(name);
  const forbidden = deny.match(name);
  let publicSide: Explanation['public'] = null;
  if (hasPublic) {
    // Fields: source, line, pattern, path. "!" patterns are listed too: they mean "not ignored".
    const { stdout } = await repo.git(
      ['check-ignore', '--no-index', '--verbose', '--stdin', '-z'],
      { input: `${name}\0`, okCodes: [1] },
    );
    const [source = '', line = '', pattern = ''] = splitNul(stdout);
    const ignored = pattern !== '' && !pattern.startsWith('!');
    if (forbidden !== undefined)
      publicSide = {
        goes: false,
        reason: 'forbidden',
        rule: forbidden,
        source: null,
        blocks: tracked,
      };
    else if (ignored)
      publicSide = {
        goes: false,
        reason: 'gitignore',
        rule: pattern,
        // A global file of the user has a full path, which says more than is needed.
        source: `${path.isAbsolute(source) ? path.basename(source) : source}:${line}`,
        blocks: tracked,
      };
    else publicSide = { goes: true, reason: 'allowed', rule: null, source: null, blocks: false };
  }

  let privateSide: Explanation['private'] = { goes: true, reason: 'everything', rule: null };
  if (segments[0] === '.doublepush') {
    // Exports are saved whatever the exclusions say.
    if (!isExport(name)) privateSide = { goes: false, reason: 'own-folder', rule: null };
  } else if ((await complete.excludedAmong([name], record.exclusions)).size > 0) {
    // Tried one by one, from the end: in Git, the last rule that matches decides.
    let rule: string | null = null;
    for (const line of record.exclusions.toReversed())
      if ((await complete.excludedAmong([name], [line])).size > 0) {
        rule = line;
        break;
      }
    privateSide = tracked
      ? { goes: true, reason: 'also-public', rule }
      : { goes: false, reason: 'excluded', rule };
  }
  return { path: name, private: privateSide, public: publicSide };
}
