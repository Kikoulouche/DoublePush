import path from 'node:path';
import { privateDirectory, readJson, writeJson } from '../../core/storage/files';
import { settingsSchema, type Settings } from '../shared/contract';

export const DEFAULTS: Settings = {
  version: 1,
  language: 'system',
  theme: 'system',
  mode: 'simple',
  textSize: 'normal',
  identity: null,
  welcomed: false,
  groups: {},
};

export class SettingsFile {
  private readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(configDirectory: string) {
    this.file = path.join(configDirectory, 'reglages.json');
  }

  async read(): Promise<Settings> {
    return (await readJson(this.file, settingsSchema)) ?? DEFAULTS;
  }

  /** One change at a time: two of them must not undo each other. */
  change(update: (settings: Settings) => Settings): Promise<Settings> {
    const next = this.queue.then(async () => {
      const settings = settingsSchema.parse(update(await this.read()));
      await privateDirectory(path.dirname(this.file));
      await writeJson(this.file, settings);
      return settings;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}
