import { ALLOW } from './hookScript';
import { checkPrePush } from './prePush';

/** Entry point of the program the pre-push hook starts. Arguments: context, remote, address. */
const [contextFile = '', , url = ''] = process.argv.slice(2);

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);

const { allowed, report } = await checkPrePush({
  contextFile,
  url,
  input: Buffer.concat(chunks).toString('utf8'),
});
if (report !== '') process.stderr.write(`${report}\n`);
if (allowed) process.stdout.write(ALLOW);
process.exitCode = allowed ? 0 : 1;
