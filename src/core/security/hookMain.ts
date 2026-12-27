import { readInput, writeError, writeOutput } from '../standardStreams';
import { ALLOW } from './hookScript';
import { checkPrePush } from './prePush';

/** Entry point of the program the pre-push hook starts. Arguments: context, remote, address. */
const [contextFile = '', , url = ''] = process.argv.slice(2);

const { allowed, report } = await checkPrePush({ contextFile, url, input: await readInput() });
if (report !== '') writeError(`${report}\n`);
if (allowed) writeOutput(ALLOW);
process.exitCode = allowed ? 0 : 1;
