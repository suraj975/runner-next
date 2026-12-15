import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('appBrowser', {
  onState: (cb: (state: unknown) => void) => {
    ipcRenderer.on('state', (_e, state) => cb(state));
    ipcRenderer.send('toolbar', 'ready');
  },
  act: (action: string, arg?: string) => ipcRenderer.send('toolbar', action, arg),
});
