import { spawn } from 'node:child_process';
import path from 'node:path';
import { findProgram, isUsable, type Program } from './programs';

/** The editors and terminals DoublePush knows how to open on a folder. */
interface Tool {
  id: string;
  name: string;
  command: string;
  /** Before the folder. Terminals start in it, and most need nothing. */
  args?: readonly string[];
  /** Usual places on Windows, below %LOCALAPPDATA% or %ProgramFiles%, when PATH lacks it. */
  windows?: readonly string[];
}

const EDITORS: readonly Tool[] = [
  {
    id: 'vscode',
    name: 'Visual Studio Code',
    command: 'code',
    windows: ['Programs\\Microsoft VS Code\\Code.exe', 'Microsoft VS Code\\Code.exe'],
  },
  {
    id: 'vscodium',
    name: 'VSCodium',
    command: 'codium',
    windows: ['Programs\\VSCodium\\VSCodium.exe', 'VSCodium\\VSCodium.exe'],
  },
  { id: 'cursor', name: 'Cursor', command: 'cursor', windows: ['Programs\\cursor\\Cursor.exe'] },
  { id: 'zed', name: 'Zed', command: 'zed', windows: ['Programs\\Zed\\Zed.exe'] },
  { id: 'zeditor', name: 'Zed', command: 'zeditor' },
  {
    id: 'sublime',
    name: 'Sublime Text',
    command: 'subl',
    windows: ['Sublime Text\\sublime_text.exe'],
  },
  { id: 'kate', name: 'Kate', command: 'kate' },
  { id: 'gnome-text-editor', name: 'GNOME Text Editor', command: 'gnome-text-editor' },
  {
    id: 'notepad++',
    name: 'Notepad++',
    command: 'notepad++',
    windows: ['Notepad++\\notepad++.exe'],
  },
];

const TERMINALS: readonly Tool[] = [
  { id: 'konsole', name: 'Konsole', command: 'konsole' },
  { id: 'gnome-terminal', name: 'GNOME Terminal', command: 'gnome-terminal' },
  { id: 'ptyxis', name: 'Ptyxis', command: 'ptyxis', args: ['--new-window'] },
  { id: 'xfce4-terminal', name: 'Xfce Terminal', command: 'xfce4-terminal' },
  { id: 'kitty', name: 'kitty', command: 'kitty' },
  { id: 'alacritty', name: 'Alacritty', command: 'alacritty' },
  { id: 'ghostty', name: 'Ghostty', command: 'ghostty' },
  { id: 'wezterm', name: 'WezTerm', command: 'wezterm' },
  { id: 'foot', name: 'foot', command: 'foot' },
  { id: 'xterm', name: 'XTerm', command: 'xterm' },
  {
    id: 'windows-terminal',
    name: 'Windows Terminal',
    command: 'wt',
    args: ['-d', '.'],
    windows: ['Microsoft\\WindowsApps\\wt.exe'],
  },
  { id: 'powershell', name: 'PowerShell', command: 'powershell' },
];

export type ToolKind = 'editor' | 'terminal';
const TOOLS: Record<ToolKind, readonly Tool[]> = { editor: EDITORS, terminal: TERMINALS };
const WINDOWS_ONLY = ['windows-terminal', 'powershell', 'notepad++'];

async function locate(tool: Tool, platform: NodeJS.Platform): Promise<Program | undefined> {
  if (WINDOWS_ONLY.includes(tool.id) && platform !== 'win32') return undefined;
  const args = tool.args ?? [];
  const found = await findProgram(tool.command, platform);
  if (found) return { file: found.file, args };
  if (platform !== 'win32') return undefined;
  for (const base of [process.env['LOCALAPPDATA'], process.env['ProgramFiles']])
    for (const place of base === undefined ? [] : (tool.windows ?? [])) {
      const file = path.join(base ?? '', place);
      if (await isUsable(file)) return { file, args };
    }
  return undefined;
}

/** Those that are installed here. */
export async function findTools(
  kind: ToolKind,
  platform = process.platform,
): Promise<{ id: string; name: string }[]> {
  const found = await Promise.all(
    TOOLS[kind].map(async (tool) => ((await locate(tool, platform)) ? tool : undefined)),
  );
  return found.flatMap((tool) => (tool ? [{ id: tool.id, name: tool.name }] : []));
}

/** `choice`: one of the tools above, or a program the user picked with the system's own dialog. */
export async function toolProgram(
  kind: ToolKind,
  choice: { id: string } | { file: string },
  platform = process.platform,
): Promise<Program | undefined> {
  // Windows cannot start anything else without a shell, and has no execution bit to tell.
  const isProgram = (file: string): boolean => platform !== 'win32' || /\.exe$/i.test(file);
  if ('file' in choice)
    return path.isAbsolute(choice.file) && isProgram(choice.file) && (await isUsable(choice.file))
      ? { file: choice.file, args: [] }
      : undefined;
  const tool = TOOLS[kind].find(({ id }) => id === choice.id);
  return tool && locate(tool, platform);
}

/** Opens a program that goes on living after DoublePush. */
export function openProgram({ file, args }: Program, options: { cwd: string }): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: options.cwd, detached: true, stdio: 'ignore' });
    child.on('error', reject);
    child.on('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
