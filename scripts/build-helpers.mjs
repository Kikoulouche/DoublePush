import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/**
 * Bundles the two programs Git starts on its own, each into one file: the pre-push check, and
 * the relay that gives a token to Git.
 */
const programs = {
  'pre-push': '../src/core/security/hookMain.ts',
  credential: '../src/core/credentials/helperMain.ts',
};

export const result = await build({
  entryPoints: Object.fromEntries(
    Object.entries(programs).map(([name, file]) => [
      name,
      fileURLToPath(new URL(file, import.meta.url)),
    ]),
  ),
  outdir: fileURLToPath(new URL('../out', import.meta.url)),
  outExtension: { '.js': '.mjs' },
  bundle: true,
  metafile: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'none',
});
