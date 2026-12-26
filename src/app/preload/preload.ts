import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Bridge, StepEvent } from '../shared/contract';

/** The page gets these two functions, and nothing of Electron or Node. */
const bridge: Bridge = {
  call: (method, input) => ipcRenderer.invoke('doublepush:call', method, input),
  onStep: (listener) => {
    const relay = (_: IpcRendererEvent, event: StepEvent): void => {
      listener(event);
    };
    ipcRenderer.on('doublepush:step', relay);
    return () => ipcRenderer.off('doublepush:step', relay);
  },
};

contextBridge.exposeInMainWorld('doublepush', bridge);
