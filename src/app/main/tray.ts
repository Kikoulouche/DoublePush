import { nativeImage, nativeTheme, Menu, Tray, type MenuItemConstructorOptions } from 'electron';
import { readFileSync } from 'node:fs';
import type { TextKey } from '../../i18n';
import type { ProjectSummary } from '../shared/contract';

export type TrayState = 'ok' | 'to-send' | 'blocked' | 'offline';

const isWaiting = ({ private: home, public: site, changes }: ProjectSummary): boolean =>
  changes > 0 || [home, site].some((side) => side?.state === 'to-send');

export function stateOf(project: ProjectSummary): TrayState {
  const states = [project.private.state, project.public?.state];
  // A folder that is not there asks for the user as well.
  if (project.failure !== null || project.exposed) return 'blocked';
  if (states.some((state) => state === 'blocked' || state === 'failed')) return 'blocked';
  if (states.includes('offline')) return 'offline';
  return isWaiting(project) || states.includes('behind') ? 'to-send' : 'ok';
}

/** The most pressing one speaks for all. */
export const worstOf = (projects: readonly ProjectSummary[]): TrayState => {
  const states = projects.map(stateOf);
  return (['blocked', 'offline', 'to-send'] as const).find((item) => states.includes(item)) ?? 'ok';
};

export interface TrayActions {
  text: (key: TextKey) => string;
  show: () => void;
  open: (project: ProjectSummary) => void;
  send: (project: ProjectSummary) => void;
  quit: () => void;
}

const MAXIMUM_PROJECTS = 12;
/** "&" would underline the next letter. */
const label = (text: string): string => text.replaceAll('&', '&&');

/** What waits comes first: this is what the icon is for. */
export function trayMenu(
  projects: readonly ProjectSummary[],
  { text, show, open, send, quit }: TrayActions,
): MenuItemConstructorOptions[] {
  const pressing = projects.filter((project) => stateOf(project) !== 'ok');
  const items = pressing
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAXIMUM_PROJECTS)
    .map((project): MenuItemConstructorOptions => {
      const state = text(`tray.state.${stateOf(project)}`);
      const actions: MenuItemConstructorOptions[] = [
        {
          label: text('tray.open'),
          click: () => {
            open(project);
          },
        },
      ];
      if (project.failure === null && isWaiting(project))
        actions.unshift({
          label: text('tray.send'),
          enabled: !project.busy,
          click: () => {
            send(project);
          },
        });
      return { label: label(`${project.name} (${state})`), submenu: actions };
    });
  return [
    { label: text('tray.show'), click: show },
    { type: 'separator' },
    ...(items.length > 0 ? items : [{ label: text('tray.nothing'), enabled: false }]),
    { type: 'separator' },
    { label: text('tray.quit'), click: quit },
  ];
}

/** Pixels for each scale of the screen. Linux shrinks a larger picture by itself. */
const SCALES: Record<'win32' | 'other', readonly [scale: number, size: number][]> = {
  win32: [
    [1, 16],
    [1.25, 20],
    [1.5, 24],
    [2, 32],
    [3, 48],
  ],
  other: [
    [1, 32],
    [2, 64],
  ],
};

function picture(folder: string, state: TrayState): Electron.NativeImage {
  const image = nativeImage.createEmpty();
  const mode = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  for (const [scaleFactor, size] of SCALES[process.platform === 'win32' ? 'win32' : 'other'])
    image.addRepresentation({
      scaleFactor,
      width: size,
      height: size,
      buffer: readFileSync(`${folder}/${mode}-${state}-${size}.png`),
    });
  return image;
}

/** The icon near the clock. */
export class TrayIcon {
  private readonly tray: Tray;
  private readonly folder: string;
  private shown = '';
  private state: TrayState = 'ok';
  private readonly repaint = (): void => {
    this.tray.setImage(picture(this.folder, this.state));
  };

  constructor(folder: string, show: () => void) {
    this.folder = folder;
    this.tray = new Tray(picture(folder, 'ok'));
    this.tray.on('click', show);
    nativeTheme.on('updated', this.repaint);
  }

  update(projects: readonly ProjectSummary[], actions: TrayActions): void {
    const state = worstOf(projects);
    if (state !== this.state) {
      this.state = state;
      this.repaint();
    }
    const menu = trayMenu(projects, actions);
    // Changing an open menu closes it: only when it would not be the same.
    const shown = JSON.stringify([state, menu]);
    if (shown === this.shown) return;
    this.shown = shown;
    this.tray.setToolTip(`DoublePush: ${actions.text(`tray.state.${state}`)}`);
    this.tray.setContextMenu(Menu.buildFromTemplate(menu));
  }

  remove(): void {
    nativeTheme.off('updated', this.repaint);
    this.tray.destroy();
  }
}
