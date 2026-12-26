import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

/**
 * Adds a project in a process that kills itself, without any warning, right before its n-th
 * action on the disk or on Git. Arguments: phase to count from, n, then the options as JSON.
 */
const [from = '', count = '0', json = '{}'] = process.argv.slice(2);
const limit = Number(count);
let journals = 0;
let actions = 0;

const act = (): void => {
  if (journals < (from === 'applying' ? 2 : 1)) return;
  actions += 1;
  if (actions === limit) process.kill(process.pid, 'SIGKILL');
};

const promises = fs.promises as unknown as Record<string, (...args: unknown[]) => unknown>;
for (const name of ['rename', 'rm', 'rmdir', 'cp']) {
  const original = promises[name];
  if (!original) throw new Error(name);
  promises[name] = (...args) => {
    act();
    if (name === 'rename' && String(args[1]).endsWith('setup.json')) journals += 1;
    return original(...args);
  };
}
const spawn = childProcess.spawn;
childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
  act();
  return spawn(...args);
}) as typeof spawn;
syncBuiltinESMExports();

const { analyzeProject } = await import('../../src/core/projects/analyze');
const { addProject } = await import('../../src/core/projects/setup');
const { DenyList } = await import('../../src/core/security/denylist');

const { folder, dataDirectory, runner, choices } = JSON.parse(json) as {
  folder: string;
  dataDirectory: string;
  runner: { command: string; args: string[] };
  choices: Parameters<typeof addProject>[1];
};
const deny = new DenyList();
const analysis = await analyzeProject({ folder, dataDirectory, deny });
await addProject(analysis, choices, { dataDirectory, deny, runner });
process.stdout.write(String(actions));
