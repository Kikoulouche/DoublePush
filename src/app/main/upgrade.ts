import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { privateDirectory, readJson, writeJson } from '../../core/storage/files';

const KEPT = 5;
const schema = z.strictObject({ version: z.string().max(100) });

/** Never copied: tokens do not belong in one more place. */
const LEFT_OUT = new Set(['jetons.json', 'version.json']);

const jsonFiles = async (folder: string): Promise<string[]> =>
  (await readdir(folder, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && !LEFT_OUT.has(entry.name))
    .map(({ name }) => name);

/**
 * The first time another version starts: copies the settings and what is known of each project,
 * as the former version left them. It must come before anything writes to them.
 */
export async function keepBeforeUpgrade(options: {
  configDirectory: string;
  dataDirectory: string;
  version: string;
}): Promise<void> {
  const { configDirectory, dataDirectory, version } = options;
  const mark = path.join(configDirectory, 'version.json');
  const former = await readJson(mark, schema).catch(() => undefined);
  if (former?.version === version) return;
  const settings = await jsonFiles(configDirectory);
  if (settings.length > 0) {
    const all = path.join(configDirectory, 'avant-mise-a-jour');
    const name = (former?.version ?? 'inconnue').replace(/[^0-9A-Za-z.-]/g, '_');
    const date = new Date().toISOString().replace(/[:.]/g, '-');
    const folder = path.join(all, `${date} ${name}`);
    await privateDirectory(all);
    await privateDirectory(folder);
    const projects = path.join(dataDirectory, 'projets');
    const ids = (await readdir(projects, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    const copies = settings.map((file) => [
      path.join(configDirectory, file),
      path.join(folder, file),
    ]);
    for (const id of ids) {
      await mkdir(path.join(folder, 'projets', id), { recursive: true, mode: 0o700 });
      for (const file of await jsonFiles(path.join(projects, id)))
        copies.push([path.join(projects, id, file), path.join(folder, 'projets', id, file)]);
    }
    for (const [from = '', to = ''] of copies) await copyFile(from, to);
    const old = (await readdir(all)).sort().slice(0, -KEPT);
    for (const item of old) await rm(path.join(all, item), { recursive: true, force: true });
  } else await privateDirectory(configDirectory);
  await writeJson(mark, { version });
}
