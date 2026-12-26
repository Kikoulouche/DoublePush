import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

// The Git settings of the person running the tests are neither used nor modified.
const home = mkdtempSync(path.join(os.tmpdir(), 'doublepush-config-'));
const config = path.join(home, 'gitconfig');
writeFileSync(
  config,
  '[user]\n\tname = Example\n\temail = example@example.invalid\n[init]\n\tdefaultBranch = main\n',
);
process.env['GIT_CONFIG_GLOBAL'] = config;
process.env['GIT_CONFIG_NOSYSTEM'] = '1';

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});
