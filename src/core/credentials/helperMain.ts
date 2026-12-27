import { connect } from 'node:net';
import { readInput, writeOutput } from '../standardStreams';
import { ASK_ADDRESS, ASK_KEY } from './auth';

/**
 * The credential helper Git starts. It forwards the question to DoublePush, and prints the
 * answer. Storing and erasing are ignored: DoublePush keeps the tokens itself.
 */
const address = process.env[ASK_ADDRESS];
const key = process.env[ASK_KEY];

if (process.argv.at(-1) === 'get' && address !== undefined && key !== undefined) {
  const question = (await readInput()).trimEnd();
  const socket = connect(address);
  socket.write(`key=${key}\n${question}\n\n`);
  try {
    const answer: Buffer[] = [];
    for await (const chunk of socket) answer.push(chunk as Buffer);
    writeOutput(Buffer.concat(answer).toString('utf8'));
  } catch {
    // Without an answer, Git reports that the authentication failed.
    process.exitCode = 1;
  }
}
