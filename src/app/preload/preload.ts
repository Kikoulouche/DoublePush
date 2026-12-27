import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Bridge, StepEvent, UpdateView } from '../shared/contract';

type Wanted = Parameters<Parameters<Bridge['onOpen']>[0]>[0];
/** Asked for while the page was still being built: given to it once it listens. */
let wanted: Wanted | undefined;
let onWanted: ((project: Wanted) => void) | undefined;
ipcRenderer.on('doublepush:open', (_: IpcRendererEvent, project: Wanted) => {
  if (onWanted) onWanted(project);
  else wanted = project;
});

/** The page gets these functions, and nothing of Electron or Node. */
const bridge: Bridge = {
  call: (method, input) => ipcRenderer.invoke('doublepush:call', method, input),
  onStep: (listener) => {
    const relay = (_: IpcRendererEvent, event: StepEvent): void => {
      listener(event);
    };
    ipcRenderer.on('doublepush:step', relay);
    return () => ipcRenderer.off('doublepush:step', relay);
  },
  onUpdate: (listener) => {
    const relay = (_: IpcRendererEvent, view: UpdateView): void => {
      listener(view);
    };
    ipcRenderer.on('doublepush:update', relay);
    return () => ipcRenderer.off('doublepush:update', relay);
  },
  onOpen: (listener) => {
    onWanted = listener;
    if (wanted) listener(wanted);
    wanted = undefined;
    return () => {
      onWanted = undefined;
    };
  },
};

contextBridge.exposeInMainWorld('doublepush', bridge);
