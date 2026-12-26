import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

/**
 * Adds, sends, receives, recovers a project, or gives it a version, in a process that kills itself, without any warning, right before its n-th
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
const { openProject } = await import('../../src/core/projects/project');
const { addProject } = await import('../../src/core/projects/setup');
const { sendAll } = await import('../../src/core/sync/send');
const { receiveAll } = await import('../../src/core/sync/receive');
const { downloadProject, placeProject } = await import('../../src/core/projects/recover');
const { createVersion } = await import('../../src/core/release/versions');
const { plainServers } = await import('./plainServers');
const { DenyList } = await import('../../src/core/security/denylist');

const { folder, dataDirectory, runner, choices, send, receive, recover, version } = JSON.parse(
  json,
) as {
  folder: string;
  dataDirectory: string;
  runner: { command: string; args: string[] };
  choices: Parameters<typeof addProject>[1];
  /** Identifier of a project to send, instead of adding one. */
  send?: string;
  receive?: string;
  /** The same, to create v1.0.0. */
  version?: string;
  recover?: { privateUrl: string; choices: Parameters<typeof placeProject>[1] };
};
const deny = new DenyList();
const context = { dataDirectory, deny, runner };
if (recover !== undefined) {
  journals = 2;
  const { privateUrl } = recover;
  const { id } = await downloadProject({ privateUrl, allowInsecure: true }, context);
  await placeProject(id, recover.choices, context);
} else if (receive !== undefined) {
  const project = await openProject(receive, context);
  journals = 2;
  const messages = { local: 'Local work', merge: 'Join' };
  await receiveAll(project, plainServers, { messages });
} else if (version !== undefined) {
  const project = await openProject(version, context);
  journals = 2;
  await createVersion(project, plainServers, { name: 'v1.0.0' });
} else if (send === undefined) {
  const analysis = await analyzeProject({ folder, dataDirectory, deny });
  await addProject(analysis, choices, context);
} else {
  const project = await openProject(send, context);
  journals = 2;
  await sendAll(project, plainServers, { message: 'Interrupted' });
}
process.stdout.write(String(actions));
