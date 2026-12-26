import { connect } from 'node:net';
import { ASK_ADDRESS, ASK_KEY } from './auth';

/**
 * The credential helper Git starts. It forwards the question to DoublePush, and prints the
 * answer. Storing and erasing are ignored: DoublePush keeps the tokens itself.
 */
const address = process.env[ASK_ADDRESS];
const key = process.env[ASK_KEY];

if (process.argv.at(-1) === 'get' && address !== undefined && key !== undefined) {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const question = Buffer.concat(chunks).toString('utf8').trimEnd();
  const socket = connect(address);
  socket.write(`key=${key}\n${question}\n\n`);
  try {
    for await (const chunk of socket) process.stdout.write(chunk as Buffer);
  } catch {
    // Without an answer, Git reports that the authentication failed.
    process.exitCode = 1;
  }
}
