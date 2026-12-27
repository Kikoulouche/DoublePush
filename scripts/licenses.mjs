import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Licenses that let DoublePush be distributed under the MIT license. Anything else stops the build. */
const ACCEPTED = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'OFL-1.1',
]);

/** The package a bundled file comes from. undefined: one of ours. */
function packageOf(file) {
  const at = file.lastIndexOf('node_modules/');
  if (at === -1) return undefined;
  const parts = file.slice(at + 'node_modules/'.length).split('/');
  const name = parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  return path.resolve(ROOT, file.slice(0, at), 'node_modules', name);
}

/** Writes the licenses of everything that is really in the bundles, and nothing else. */
export async function writeLicenses(files, target) {
  const folders = [...new Set(files.map(packageOf).filter(Boolean))].sort();
  const parts = [];
  for (const folder of folders) {
    const { name, version, license } = JSON.parse(
      await readFile(path.join(folder, 'package.json'), 'utf8'),
    );
    if (!ACCEPTED.has(license)) throw new Error(`${name}: license ${license} is not accepted.`);
    const file = (await readdir(folder)).find((item) => /^(licen[sc]e|copying)/i.test(item));
    if (!file) throw new Error(`${name}: no license file.`);
    const text = await readFile(path.join(folder, file), 'utf8');
    parts.push(`${name} ${version} (${license})\n\n${text.trim()}`);
  }
  const fonts = await readFile(path.join(ROOT, 'charte/polices/LICENSE-OFL.txt'), 'utf8');
  parts.push(`IBM Plex (OFL-1.1)\n\n${fonts.trim()}`);
  const intro =
    'DoublePush includes the following software. The licenses of Electron and Chromium are in\n' +
    'LICENSE.electron.txt and LICENSES.chromium.html.';
  const line = `\n\n${'-'.repeat(80)}\n\n`;
  await writeFile(target, [intro, ...parts].join(line) + '\n');
  return folders.length;
}
