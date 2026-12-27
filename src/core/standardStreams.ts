import { readSync, writeSync } from 'node:fs';

/**
 * What the two programs started by Git read and write. On Windows, Electron replaces the input of
 * its main process with one that is always empty, so the real one is read directly.
 */
const isWindows = process.platform === 'win32';

export async function readInput(): Promise<string> {
  const chunks: Buffer[] = [];
  if (!isWindows) for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  else
    for (;;) {
      const buffer = Buffer.alloc(64 * 1024);
      let length = 0;
      try {
        length = readSync(0, buffer);
      } catch (error) {
        // The other end of a pipe was closed.
        if (!(error instanceof Error && 'code' in error && error.code === 'EOF')) throw error;
      }
      if (length === 0) break;
      chunks.push(buffer.subarray(0, length));
    }
  return Buffer.concat(chunks).toString('utf8');
}

function write(stream: 1 | 2, text: string): void {
  if (!isWindows) (stream === 1 ? process.stdout : process.stderr).write(text);
  else
    for (let rest = Buffer.from(text); rest.length > 0;)
      rest = rest.subarray(writeSync(stream, rest));
}

export const writeOutput = (text: string): void => {
  write(1, text);
};
export const writeError = (text: string): void => {
  write(2, text);
};

/** Resolves once everything is written: Git reads the answer until the end. */
export const outputWritten = (): Promise<void> =>
  isWindows
    ? Promise.resolve()
    : new Promise((resolve) => {
        process.stdout.write('', () => {
          resolve();
        });
      });
