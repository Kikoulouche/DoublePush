import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/** Bundles the pre-push checker into one file, so that a hook can start it on its own. */
export async function buildHook() {
  const outfile = fileURLToPath(new URL('../out/pre-push.mjs', import.meta.url));
  await build({
    entryPoints: [fileURLToPath(new URL('../src/core/security/hookMain.ts', import.meta.url))],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    legalComments: 'none',
  });
  return outfile;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await buildHook());
