import { app, BaseWindow, ipcMain, nativeImage, session, WebContentsView } from 'electron';
import { logoBitmap, type LogoOptions } from './logo.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { controlServer } from './control.js';
import { freePath, partPath, safeName } from './downloads.js';
import { removeDesktopFile, writeDesktopFile } from './home.js';
import { addressFor } from './links.js';
import { Tabs } from './tabs.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOLBAR_HEIGHT = 84;
const BLANK = 'about:blank';
/** What a page in the app browser may do without asking; everything else (camera, location, notifications) is refused. */
const ALLOWED_PERMISSIONS = ['clipboard-sanitized-write', 'fullscreen'];

const arg = (name: string) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** The app browser's process: one window of tabs, the DevTools port agents attach to, and the control port. */
export function run(home: string): void {
  const cdpPort = Number(arg('cdp-port'));
  const parentPid = Number(arg('parent-pid'));
  if (!cdpPort) {
    process.stderr.write('the app browser is started by the desktop app, with --cdp-port\n');
    app.exit(2);
    return;
  }
  app.setName('Runner Next App Browser');
  const logoImage = (size: number, o: LogoOptions = {}) => nativeImage.createFromBitmap(logoBitmap(size, o), { width: size, height: size });
  const pipe = process.platform === 'win32';
  if (!pipe) {
    app.commandLine.appendSwitch('remote-debugging-port', String(cdpPort));
    app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
  }

  const tabs = new Tabs(randomUUID);
  const views = new Map<string, WebContentsView>();
  /** A session's tab saves what it downloads in the session's own folder; a tab with no entry saves to Downloads. */
  const downloadDirs = new Map<string, string>();
  const saving = new Set<string>();
  let win: BaseWindow | null = null;
  let toolbar: WebContentsView | null = null;
  let controlPort = 0;
  let raised: WebContentsView | null = null;

  const publish = () => {
    if (!win || !toolbar) return;
    const { width, height } = win.getContentBounds();
    const state = tabs.state();
    toolbar.setBounds({ x: 0, y: 0, width, height: TOOLBAR_HEIGHT });
    for (const view of views.values()) view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width, height: Math.max(0, height - TOOLBAR_HEIGHT) });
    // Tabs are stacked, the front one on top, and none is hidden: a hidden page stops painting, and a screenshot of it never comes.
    const frontView = state.active ? views.get(state.active) : undefined;
    if (frontView && raised !== frontView) {
      win.contentView.addChildView(frontView);
      raised = frontView;
    }
    const front = frontView?.webContents;
    win.setTitle(state.tabs.find(t => t.id === state.active)?.label ?? 'App browser');
    toolbar.webContents.send('state', { ...state, canGoBack: front?.navigationHistory.canGoBack() ?? false, canGoForward: front?.navigationHistory.canGoForward() ?? false });
  };

  const closeTab = (id: string) => {
    const view = views.get(id);
    if (!view) return;
    views.delete(id);
    downloadDirs.delete(id);
    tabs.close(id);
    win?.contentView.removeChildView(view);
    view.webContents.close();
    if (views.size === 0) win?.close();
    else publish();
  };

  const ensureWindow = () => {
    if (win) return win;
    const w = new BaseWindow({ width: 1280, height: 860, title: 'App browser', show: false, icon: logoImage(256) });
    const bar = new WebContentsView({ webPreferences: { preload: join(HERE, 'toolbar-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    w.contentView.addChildView(bar);
    void bar.webContents.loadFile(join(HERE, '..', 'static', 'toolbar.html'));
    w.on('resize', publish);
    w.on('closed', () => {
      // An agent whose tab went with the window is told so by the browser proxy: it finds no tab with its marker.
      for (const [id, view] of [...views]) {
        if (!view.webContents.isDestroyed()) view.webContents.close();
        views.delete(id);
        downloadDirs.delete(id);
        tabs.close(id);
      }
      if (!bar.webContents.isDestroyed()) bar.webContents.close();
      win = null;
      toolbar = null;
    });
    win = w;
    toolbar = bar;
    return w;
  };

  const openTab = (a: { url: string; agent?: string; downloadsDir?: string | null }): string => {
    const w = ensureWindow();
    const { id } = tabs.open(a);
    if (a.downloadsDir) downloadDirs.set(id, a.downloadsDir);
    // Not throttled in the background: an agent takes a screenshot of a tab that is behind another tab or another window.
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    views.set(id, view);
    w.contentView.addChildView(view);
    const wc = view.webContents;
    wc.on('page-title-updated', (_e, title) => { tabs.update(id, { title }); publish(); });
    wc.on('did-navigate', (_e, url) => { tabs.update(id, { url, title: '' }); publish(); });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame) { tabs.update(id, { url }); publish(); } });
    wc.setWindowOpenHandler(({ url }) => {
      // A page that opens its export in a new tab: the file still belongs to the session that clicked.
      if (addressFor(url)) openTab({ url, downloadsDir: downloadDirs.get(id) ?? null });
      return { action: 'deny' };
    });
    void wc.loadURL(a.url).catch(() => {});
    publish();
    return id;
  };

  const show = () => {
    if (views.size === 0) openTab({ url: BLANK });
    win!.show();
    win!.focus();
  };

  ipcMain.on('toolbar', (e, action: string, value?: string) => {
    if (e.sender !== toolbar?.webContents) return;
    const front = tabs.state().active;
    const wc = front ? views.get(front)?.webContents : undefined;
    if (action === 'select' && value) tabs.select(value);
    else if (action === 'close' && value) return closeTab(value);
    else if (action === 'new') openTab({ url: BLANK });
    else if (action === 'navigate' && wc) {
      const url = addressFor(value ?? '');
      if (url) void wc.loadURL(url).catch(() => {});
    } else if (action === 'back') wc?.navigationHistory.goBack();
    else if (action === 'forward') wc?.navigationHistory.goForward();
    else if (action === 'reload') wc?.reload();
    publish();
  });

  // The process outlives its window: the runner may ask for a tab at any time.
  app.on('window-all-closed', () => {});

  void app.whenReady().then(async () => {
    if (process.platform === 'darwin') app.dock?.setIcon(logoImage(512, { inset: 0.1 }));
    if (process.platform === 'win32') {
      process.on('message', message => {
        if (message !== 'quit') return;
        void session.defaultSession.cookies.flushStore()
          .catch(() => process.stderr.write('Windows app browser could not save the latest sign-in.\n'))
          .finally(() => app.quit());
      });
      session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.includes(permission));
    }
    session.defaultSession.setPermissionRequestHandler((_wc, permission, allow) => allow(ALLOWED_PERMISSIONS.includes(permission)));
    // Electron would ask where to save with the system's file dialog, which no agent can see or click (plan 53).
    session.defaultSession.on('will-download', (_e, item, wc) => {
      const tab = [...views].find(([, view]) => view.webContents === wc)?.[0];
      const dir = (tab && downloadDirs.get(tab)) ?? app.getPath('downloads');
      mkdirSync(dir, { recursive: true });
      // Chromium may announce another transfer before the first .part file exists.
      const final = freePath(dir, safeName(item.getFilename()), p => existsSync(p) || (pipe && saving.has(p.toLowerCase())));
      if (pipe) saving.add(final.toLowerCase());
      const part = partPath(final);
      item.setSavePath(part);
      // A tab a page opened only for this file never shows a page; it goes when the file is in.
      const emptyTab = tab && !wc.getURL() ? tab : null;
      item.once('done', (_done, state) => {
        if (pipe) saving.delete(final.toLowerCase());
        if (state === 'completed') renameSync(part, final);
        else rmSync(part, { force: true });
        if (emptyTab && views.size > 1) closeTab(emptyTab);
      });
    });
    const token = randomBytes(32).toString('hex');
    const server = controlServer(token, {
      openAgentTab: (title, downloadsDir) => {
        const marker = randomUUID();
        const fresh = !win;
        const earlier = tabs.finished(title);
        const tabId = openTab({ url: `http://127.0.0.1:${controlPort}/waiting/${marker}`, agent: title, downloadsDir });
        // After the new tab, so the window does not close on its last tab and open again.
        for (const id of earlier) closeTab(id);
        // An agent's tab comes up without taking the keyboard from what the operator is typing in.
        if (fresh) win!.showInactive();
        return { tabId, marker };
      },
      markDone: tabId => { const known = tabs.markDone(tabId); publish(); return known; },
      openUrl: url => { openTab({ url }); show(); },
      show,
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    controlPort = (server.address() as { port: number }).port;
    // Chromium takes the DevTools port without saying whether it got it; a port another program holds would send agents there.
    const ours = pipe ? process.argv.includes('--remote-debugging-pipe')
      : await fetch(`http://127.0.0.1:${cdpPort}/json/version`).then(r => r.json() as Promise<{ Browser?: string }>).then(v => /electron|chrome/i.test(v.Browser ?? ''), () => false);
    if (ours) writeDesktopFile(home, { pid: process.pid, cdpPort, controlPort, token });
    else process.stderr.write(`the DevTools port ${cdpPort} did not open; checks and questions keep using Chrome\n`);
    app.on('will-quit', () => { removeDesktopFile(home, process.pid); server.close(); });
    if (parentPid) setInterval(() => { if (!alive(parentPid)) app.quit(); }, 2000);
  });
}
