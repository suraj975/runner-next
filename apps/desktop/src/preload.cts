import { contextBridge, ipcRenderer } from 'electron';

const webOrigin = process.argv.find(a => a.startsWith('--rn-web-origin='))?.slice('--rn-web-origin='.length);

// The board gets the desktop bridge; the app's own start page gets its two calls; any other page gets nothing.
if (location.origin === webOrigin) {
  contextBridge.exposeInMainWorld('runnerDesktop', {
    openInAppBrowser: (url: string) => ipcRenderer.invoke('desktop:open-in-app-browser', url),
    pickFolder: () => ipcRenderer.invoke('desktop:pick-folder'),
    setWaiting: (n: number) => ipcRenderer.send('desktop:set-waiting', n),
    show: () => ipcRenderer.send('desktop:show'),
  });
} else if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('runnerStart', {
    state: () => ipcRenderer.invoke('start:state'),
    start: () => ipcRenderer.send('start:start'),
    onState: (cb: (state: unknown) => void) => { ipcRenderer.on('start:state', (_e, state) => cb(state)); },
  });
}
