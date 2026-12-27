import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * Writes the version and the sums in the AUR recipes:
 *   node scripts/aur.mjs <package for pacman> <archive of the sources>
 */
const at = (file) => fileURLToPath(new URL(`../${file}`, import.meta.url));
const [binary, sources] = process.argv.slice(2);
if (!binary || !sources) throw new Error('Two files are needed.');
const { version } = JSON.parse(await readFile(at('package.json'), 'utf8'));
for (const [name, file] of [
  ['doublepush-bin', binary],
  ['doublepush', sources],
]) {
  const sum = createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
  const recipe = at(`packaging/aur/${name}/PKGBUILD`);
  const text = await readFile(recipe, 'utf8');
  await writeFile(
    recipe,
    text
      .replace(/^_version=.*$/m, `_version=${version}`)
      .replace(/^pkgrel=.*$/m, 'pkgrel=1')
      .replace(/^sha256sums=.*$/m, `sha256sums=('${sum}')`),
  );
}
