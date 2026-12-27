import type { Language } from '../../i18n/languages';
import { inheritedAuth, OWN_AUTH, type GitAuth } from '../credentials/auth';
import { DoublePushError } from '../errors';
import { listServer } from '../git/remote';
import { isOid, ZERO_OID } from '../git/objects';
import { PublicRepo } from '../git/publicRepo';
import { readJson } from '../storage/files';
import { Allowances } from './allowances';
import { DenyList } from './denylist';
import { assertNotLinked, assertPublicDestination } from './destination';
import { PublicGuard, type OutgoingRef } from './guard';
import { hookContextSchema } from './protect';
import { formatFailure, formatFindings, formatHold } from './report';

/** The commits a server says it has. An empty answer only means that more will be checked. */
export async function serverTips(
  repo: PublicRepo,
  url: string,
  auth: GitAuth = OWN_AUTH,
): Promise<string[]> {
  try {
    const signal = AbortSignal.timeout(15_000);
    return (await listServer(url, { cwd: repo.root, auth, signal })).map(([oid]) => oid);
  } catch {
    return [];
  }
}

/** What Git writes to the hook: "<local ref> <local oid> <remote ref> <remote oid>". */
function parseRefs(input: string): { refs: OutgoingRef[]; known: string[]; hasNew: boolean } {
  const refs: OutgoingRef[] = [];
  const known: string[] = [];
  let hasNew = false;
  for (const line of input.split(/\r?\n/)) {
    if (line === '') continue;
    const fields = line.split(' ');
    const [remoteOid = '', name = '', oid = ''] = fields.reverse();
    if (fields.length < 4 || !isOid(oid) || !isOid(remoteOid))
      throw new DoublePushError('check-failed', 'Unexpected input from Git.');
    if (ZERO_OID.test(oid)) continue; // a deletion publishes nothing
    refs.push({ oid, name });
    if (ZERO_OID.test(remoteOid)) hasNew = true;
    else known.push(remoteOid);
  }
  return { refs, known, hasNew };
}

/** The whole pre-push check. It never throws: any problem is a refusal. */
export async function checkPrePush(options: {
  contextFile: string;
  url: string;
  input: string;
}): Promise<{ allowed: boolean; report: string }> {
  let language: Language = 'en';
  try {
    const context = await readJson(options.contextFile, hookContextSchema);
    if (!context) throw new DoublePushError('check-failed', 'The settings of the check are gone.');
    language = context.language;

    const repo = await PublicRepo.open(context.root);
    if (context.complete) {
      assertPublicDestination(options.url, context.complete.url, repo.root);
      await assertNotLinked(repo, context.complete);
    }
    // The hook never asks about nothing. An empty question means that it was lost on the way.
    if (options.input.trim() === '')
      throw new DoublePushError('check-failed', 'The check did not receive what Git sends.');
    const { refs, known, hasNew } = parseRefs(options.input);
    // Only deletions.
    if (refs.length === 0) return { allowed: true, report: '' };
    if (context.hold) return { allowed: false, report: formatHold(language) };
    if (hasNew) known.push(...(await serverTips(repo, options.url, inheritedAuth())));

    const guard = await PublicGuard.create({
      repo,
      deny: new DenyList(context.forbidden),
      allowances: await Allowances.load(context.allowances),
    });
    const { blocking } = await guard.checkOutgoing(refs, known);
    if (blocking.length === 0) return { allowed: true, report: '' };
    return { allowed: false, report: formatFindings(blocking, language) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Unknown error';
    return { allowed: false, report: formatFailure(reason, language) };
  }
}
