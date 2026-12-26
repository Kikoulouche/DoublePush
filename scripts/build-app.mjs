import { copyFile, cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { build as buildPage } from 'vite';

/** Builds the application into out/. The programs Git starts come from build-helpers.mjs. */
const at = (file) => fileURLToPath(new URL(`../${file}`, import.meta.url));
const common = {
  bundle: true,
  platform: 'node',
  external: ['electron'],
  legalComments: 'none',
  logLevel: 'warning',
};

await mkdir(at('out'), { recursive: true });
await Promise.all([
  import('./build-helpers.mjs'),
  build({
    ...common,
    entryPoints: [at('src/app/main/main.ts')],
    outfile: at('out/main.mjs'),
    format: 'esm',
    target: 'node22',
    // Loaded at run time, only when Git asks for them.
    external: ['electron', './pre-push.mjs', './credential.mjs'],
  }),
  build({
    ...common,
    entryPoints: [at('src/app/preload/preload.ts')],
    outfile: at('out/preload.cjs'),
    format: 'cjs',
    target: 'node22',
  }),
  buildPage({ configFile: at('vite.config.ts'), logLevel: 'warn' }),
  copyFile(at('charte/png/icone-256.png'), at('out/icon.png')),
  cp(at('charte/tray'), at('out/tray'), { recursive: true }),
]);
