import { copyFile, cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { build as buildPage } from 'vite';
import { writeLicenses } from './licenses.mjs';

/** Builds the application into out/. The programs Git starts come from build-helpers.mjs. */
// For the tests of the packages: --updates-from=http://127.0.0.1:1234
const option = process.argv.find((arg) => arg.startsWith('--updates-from='));
const localUpdates = option?.slice(option.indexOf('=') + 1) ?? '';
if (localUpdates !== '') console.warn(`For the tests only: updates come from ${localUpdates}`);

const at = (file) => fileURLToPath(new URL(`../${file}`, import.meta.url));
const common = {
  bundle: true,
  platform: 'node',
  external: ['electron'],
  legalComments: 'none',
  logLevel: 'warning',
  metafile: true,
};

/** What ends up in the page. The style sheet is one file, whatever it was made from. */
const inPage = ['node_modules/tailwindcss/package.json'];
const listModules = {
  name: 'list-modules',
  generateBundle(_, bundle) {
    for (const chunk of Object.values(bundle))
      if (chunk.type === 'chunk') inPage.push(...Object.keys(chunk.modules));
  },
};

// Started by the tests, it would otherwise take the React of the developers.
process.env.NODE_ENV = 'production';

await mkdir(at('out'), { recursive: true });
const [helpers, ...programs] = await Promise.all([
  import('./build-helpers.mjs'),
  build({
    ...common,
    entryPoints: [at('src/app/main/main.ts')],
    outfile: at('out/main.mjs'),
    format: 'esm',
    target: 'node22',
    define: { LOCAL_UPDATES: JSON.stringify(localUpdates) },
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
  buildPage({ configFile: at('vite.config.ts'), logLevel: 'warn', plugins: [listModules] }),
  copyFile(at('charte/png/icone-256.png'), at('out/icon.png')),
  cp(at('charte/tray'), at('out/tray'), { recursive: true }),
]);

const bundled = [helpers.result, ...programs]
  .flatMap((result) => Object.keys(result?.metafile?.inputs ?? {}))
  .concat(inPage.map((file) => file.replace(/^\0/, '').replace(/\?.*$/, '')));
await writeLicenses(bundled, at('out/THIRD-PARTY.txt'));
