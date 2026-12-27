import { readInput, writeError, writeOutput } from '../standardStreams';
import { ALLOW } from './hookScript';
import { checkPrePush } from './prePush';

/**
 * Entry point of the program the pre-push hook starts, with the path of the context. It then reads
 * the address of the push, on a line of its own, and what Git says.
 */
const [contextFile = ''] = process.argv.slice(2);
const [url = '', ...lines] = (await readInput()).split('\n');

const { allowed, report } = await checkPrePush({ contextFile, url, input: lines.join('\n') });
if (report !== '') writeError(`${report}\n`);
if (allowed) writeOutput(ALLOW);
process.exitCode = allowed ? 0 : 1;
