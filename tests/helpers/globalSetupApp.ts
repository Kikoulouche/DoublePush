import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export default function setup(): void {
  const script = fileURLToPath(new URL('../../scripts/build-app.mjs', import.meta.url));
  // Already done by the one who starts several groups at the same time.
  if (process.env['DOUBLEPUSH_BUILT']) return;
  execFileSync(process.execPath, [script], { stdio: 'inherit' });
}
