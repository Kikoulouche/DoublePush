import { findProgram, runTool } from './programs';

const QUESTION = ['org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus'];
const WATCHER = 'org.kde.StatusNotifierWatcher';
/** Usual programs that can ask one question to the session bus. */
const ASKERS: readonly [string, readonly string[]][] = [
  ['busctl', ['--user', 'call', ...QUESTION, 'NameHasOwner', 's', WATCHER]],
  [
    'gdbus',
    [
      ...['call', '--session', '--dest', 'org.freedesktop.DBus'],
      ...['--object-path', '/org/freedesktop/DBus'],
      ...['--method', 'org.freedesktop.DBus.NameHasOwner', WATCHER],
    ],
  ],
];

/**
 * Whether something shows the icons near the clock. GNOME does not without an extension: hiding
 * the window there would leave no way back to it. In doubt, the answer is no.
 */
export async function hasNotificationArea(platform = process.platform): Promise<boolean> {
  if (platform !== 'linux') return true;
  for (const [name, args] of ASKERS) {
    const program = await findProgram(name);
    if (!program) continue;
    let answer = '';
    try {
      const { code } = await runTool(
        { file: program.file, args },
        {
          cwd: '/',
          env: process.env,
          onOutput: (chunk) => {
            answer += chunk.toString('utf8');
          },
          signal: AbortSignal.timeout(3000),
        },
      );
      if (code === 0) return /\btrue\b/.test(answer);
    } catch {
      // Tried with the next one.
    }
  }
  return false;
}
