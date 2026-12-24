import { waitingIcon } from './windows-badge.js';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, session, shell, Tray, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { readDesktopFile, runningNode, type DesktopFile } from './home.js';
import { claimsLinks, closeHides, jobRoute, linkFromArgv, linkTarget, parseJobLink, restartsAppBrowser, staysWithoutWindows, trayClickOpens } from './links.js';
import { logoBitmap, type LogoOptions } from './logo.js';
import { findNode22, pathFromShell, SHELL_PATH_COMMAND, type NodeProbe } from './node.js';
import { healthy, signInLinkCommand, startCommand, startState, WEB_URL } from './server.js';
import { reloadIfNewBuild, TYPING_CHECK } from './build-watch.js';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The repository the app runs from: apps/desktop/dist is three folders in. */
const ROOT = join(HERE, '..', '..', '..');
const START_PAGE = join(HERE, '..', 'static', 'start.html');
const WEB_ORIGIN = new URL(WEB_URL).origin;
/** What the board may do without a prompt: its own notifications, the microphone for dictation, and the clipboard. */
const BOARD_PERMISSIONS = ['notifications', 'media', 'clipboard-read', 'clipboard-sanitized-write'];
const START_WAIT_MS = 180_000;
const BUILD_CHECK_MS = 15_000;
/** Opens a database in memory: better-sqlite3 loads its native part only then, and that part fits one Node version. */
const NATIVE_CHECK = 'new (require("better-sqlite3"))(":memory:").close()';

type StartView = { kind: 'stopped' } | { kind: 'no_node'; detail?: string } | { kind: 'starting' } | { kind: 'failed'; detail: string };

const originOf = (url: string | undefined) => { try { return new URL(url ?? '').origin; } catch { return null; } };

/**
 * The login shell's PATH. An app opened from the Dock or a launcher gets a bare PATH, without nvm, Homebrew or the
 * agents' own CLIs, and the runner it starts needs them. Windows gives every program the full PATH already.
 */
function fullPath(): string {
  const own = process.env.PATH ?? '';
  if (process.platform === 'win32') return own;
  try {
    const out = execFileSync(process.env.SHELL ?? '/bin/sh', ['-ilc', SHELL_PATH_COMMAND], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const fromShell = pathFromShell(out);
    return fromShell ? [...new Set([...fromShell.split(delimiter), ...own.split(delimiter)])].filter(Boolean).join(delimiter) : own;
  } catch {
    return own;
  }
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const srv = createServer();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});

const logoImage = (size: number, o: LogoOptions = {}) => nativeImage.createFromBitmap(logoBitmap(size, o), { width: size, height: size });

/** The mark for the tray: macOS tints the two arrows for its menu bar; elsewhere it is the blue tile. */
function trayIcon() {
  const size = 32;
  const mac = process.platform === 'darwin';
  const image = nativeImage.createFromBitmap(logoBitmap(size, mac ? { tile: false, mark: 1.7 } : {}), { width: size, height: size, scaleFactor: 2 });
  if (mac) image.setTemplateImage(true);
  return image;
}

/** The board's window, the tray, links, and the app browser's process. */
export function run(home: string): void {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.setName('Runner Next');
  if (process.platform === 'win32') app.setAppUserModelId('dev.runner-next.desktop');
  if (claimsLinks(process.platform, app.isPackaged)) {
    // Run from the repository, the link has to start Electron with this app's folder.
    if (app.isPackaged) app.setAsDefaultProtocolClient('runner-next');
    else app.setAsDefaultProtocolClient('runner-next', process.execPath, [app.getAppPath()]);
  }

  const path = fullPath();
  const versions = new Map<string, string | null>();
  const loading = new Map<string, boolean>();
  const once = <T>(seen: Map<string, T>, file: string, find: () => T): T => {
    if (!seen.has(file)) seen.set(file, find());
    return seen.get(file)!;
  };
  const probe: NodeProbe = {
    platform: process.platform, env: { ...process.env, PATH: path }, home: homedir(), preferred: runningNode(home),
    list: dir => { try { return readdirSync(dir); } catch { return []; } },
    version: file => once(versions, file, () => { try { return existsSync(file) ? execFileSync(file, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim() : null; } catch { return null; } }),
    loads: file => once(loading, file, () => { try { execFileSync(file, ['-e', NATIVE_CHECK], { cwd: ROOT, timeout: 10_000, stdio: 'ignore' }); return true; } catch { return false; } }),
  };

  let win: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let appBrowser: ChildProcess | null = null;
  let quitting = false;
  let startView: StartView = { kind: 'stopped' };
  let startNode: string | null = null;
  let pendingJob = parseJobLink(linkFromArgv(process.argv) ?? '');

  const fromBoard = (e: IpcMainEvent | IpcMainInvokeEvent) => originOf(e.senderFrame?.url) === WEB_ORIGIN;
  const fromStartPage = (e: IpcMainEvent | IpcMainInvokeEvent) => e.senderFrame?.url.split(/[?#]/)[0] === pathToFileURL(START_PAGE).href;

  const show = () => {
    if (!win) return void openWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  const setStartView = (view: StartView) => {
    startView = view;
    win?.webContents.send('start:state', view);
  };

  /** The board, through a one-time sign-in link; a sign-in the window still holds is kept and the code left unused. */
  async function openBoard(): Promise<void> {
    if (!win) return;
    let url = `${WEB_URL}/`;
    const node = findNode22(probe);
    if (node) {
      const c = signInLinkCommand(node, ROOT);
      const link = await promisify(execFile)(c.file, c.args, { cwd: c.cwd, timeout: 30_000 }).then(r => r.stdout.trim().split('\n').at(-1), (e: Error) => {
        process.stderr.write(`no sign-in link, so the board asks for a sign-in: ${e.message.trim().split('\n').at(-1)}\n`);
        return undefined;
      });
      if (link && originOf(link) === WEB_ORIGIN) url = link;
    } else process.stderr.write('no Node 22 found to make a sign-in link with, so the board asks for a sign-in\n');
    await win.loadURL(url).catch(() => {});
  }

  async function boot(): Promise<void> {
    const state = await startState({ healthy: () => healthy(), findNode: () => findNode22(probe) });
    if (state.kind === 'running') return openBoard();
    startNode = state.kind === 'stopped' ? state.node : null;
    startView = state.kind === 'no_node' && process.platform === 'win32'
      ? { kind: 'no_node', detail: 'Install Node 22, run npm.cmd ci in the Runner Next folder using that Node, then reopen the app.' }
      : { kind: state.kind };
    await win?.loadFile(START_PAGE).catch(() => {});
  }

  /** Runs what `npm start` runs, apart from this app so quitting the app leaves it running, and opens the board once it answers. */
  async function startRunnerNext(): Promise<void> {
    if (!startNode || startView.kind === 'starting') return;
    setStartView({ kind: 'starting' });
    mkdirSync(join(home, 'logs'), { recursive: true });
    const logFile = join(home, 'logs', 'desktop-start.log');
    const log = openSync(logFile, 'w');
    const c = startCommand(startNode, ROOT);
    let ended: string | null = null;
    const child = spawn(c.file, c.args, { cwd: c.cwd, detached: true, windowsHide: true, stdio: ['ignore', log, log], env: { ...process.env, PATH: path } });
    child.on('error', e => { ended = e.message; });
    child.on('exit', code => { ended = `it stopped with exit code ${code}`; });
    child.unref();
    const until = Date.now() + START_WAIT_MS;
    while (Date.now() < until && ended === null) {
      if (await healthy()) return openBoard();
      await new Promise(r => setTimeout(r, 1000));
    }
    const tail = (() => { try { return readFileSync(logFile, 'utf8').trim().split('\n').slice(-8).join('\n'); } catch { return ''; } })();
    setStartView({ kind: 'failed', detail: [ended ?? 'it did not answer in three minutes', tail].filter(Boolean).join('\n') });
  }

  /** The app browser's process, started when first needed and again if it has gone; null when it does not come up. */
  async function ensureAppBrowser(): Promise<DesktopFile | null> {
    if (!appBrowser || appBrowser.exitCode !== null) {
      const cdpPort = await freePort();
      // Its errors come out with this app's own: it has no window to show them in.
      const pipe = process.platform === 'win32';
      const child = spawn(process.execPath, [...(app.isPackaged ? [] : [app.getAppPath()]), '--app-browser', `--cdp-port=${cdpPort}`, `--parent-pid=${process.pid}`, ...(pipe ? ['--remote-debugging-pipe'] : [])],
        { stdio: pipe ? ['ignore', 'ignore', 'inherit', 'pipe', 'pipe', 'ipc'] : ['ignore', 'ignore', 'inherit'] });
      const started = Date.now();
      child.on('exit', () => {
        if (appBrowser === child) appBrowser = null;
        if (restartsAppBrowser(Date.now() - started, quitting)) void ensureAppBrowser();
      });
      appBrowser = child;
      if (pipe) {
        const { servePipe } = await import('./windows-pipe.js');
        try {
          const bridge = await servePipe(child.stdio[3] as import('node:stream').Writable, child.stdio[4] as import('node:stream').Readable, () => {
            const file = readDesktopFile(home);
            return file?.pid === child.pid && file?.cdpPort === cdpPort ? file.token : undefined;
          }, cdpPort);
          child.once('exit', bridge.close);
        } catch {
          child.kill();
          process.stderr.write('Windows app browser could not open its private connection. Restart Runner Next.\n');
          return null;
        }
      }
    }
    for (let i = 0; i < 100; i++) {
      const file = readDesktopFile(home);
      if (file && file.pid === appBrowser?.pid) return file;
      if (!appBrowser) return null;
      await new Promise(r => setTimeout(r, 100));
    }
    return null;
  }

  async function askAppBrowser(path: string, body: unknown = {}): Promise<boolean> {
    const file = await ensureAppBrowser();
    if (!file) return false;
    return fetch(`http://127.0.0.1:${file.controlPort}${path}`, { method: 'POST', headers: { authorization: `Bearer ${file.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(r => r.ok, () => false);
  }

  function openLink(link: string): void {
    const jobId = parseJobLink(link);
    if (!jobId) return;
    // macOS can hand over the link that launched the app before the app may open a window.
    if (!app.isReady()) return void (pendingJob = jobId);
    show();
    if (win && originOf(win.webContents.getURL()) === WEB_ORIGIN && !win.webContents.getURL().includes('#/sign-in')) void win.loadURL(jobRoute(WEB_URL, jobId));
    else pendingJob = jobId;
  }

  function openWindow(): void {
    const w = new BrowserWindow({
      width: 1440, height: 920, title: 'Runner Next', icon: logoImage(256),
      webPreferences: { preload: join(HERE, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, additionalArguments: [`--rn-web-origin=${WEB_ORIGIN}`] },
    });
    win = w;
    const outside = (url: string) => { if (linkTarget(url, WEB_URL) === 'outside') void shell.openExternal(url); };
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (linkTarget(url, WEB_URL) === 'inside') void w.loadURL(url);
      else outside(url);
      return { action: 'deny' };
    });
    w.webContents.on('will-navigate', (e, url) => {
      if (linkTarget(url, WEB_URL) === 'inside') return;
      e.preventDefault();
      outside(url);
    });
    // A link that arrived before the board was signed in opens its job once the sign-in page has gone.
    w.webContents.on('did-navigate-in-page', (_e, url) => {
      if (!pendingJob || originOf(url) !== WEB_ORIGIN || url.includes('#/sign-in')) return;
      const jobId = pendingJob;
      pendingJob = null;
      void w.loadURL(jobRoute(WEB_URL, jobId));
    });
    w.on('close', e => {
      if (!closeHides({ platform: process.platform, hasTray: tray !== null, quitting, showsBoard: board() !== null })) return;
      e.preventDefault();
      // A full-screen window hidden on macOS leaves its black space behind.
      if (w.isFullScreen()) {
        w.once('leave-full-screen', () => w.hide());
        w.setFullScreen(false);
      } else w.hide();
    });
    w.on('closed', () => { if (win === w) win = null; });
    void boot();
  }

  /** The board's window, when it shows the board. */
  const board = () => win && !win.isDestroyed() && originOf(win.webContents.getURL()) === WEB_ORIGIN ? win.webContents : null;
  let checkingBuild = false;
  async function checkBuild(): Promise<void> {
    if (checkingBuild || !board()) return;
    checkingBuild = true;
    try {
      await reloadIfNewBuild({
        served: () => fetch(`${WEB_URL}/`, { signal: AbortSignal.timeout(3000) }).then(r => r.ok ? r.text() : null),
        shown: async () => await board()?.executeJavaScript('document.querySelector(\'script[type="module"][src]\')?.src ?? null') as string | null ?? null,
        typing: async () => await board()?.executeJavaScript(TYPING_CHECK) === true,
        reload: () => board()?.reloadIgnoringCache(),
      });
    } finally {
      checkingBuild = false;
    }
  }

  ipcMain.handle('start:state', e => fromStartPage(e) ? startView : null);
  ipcMain.on('start:start', e => { if (fromStartPage(e)) void startRunnerNext(); });
  ipcMain.handle('desktop:open-in-app-browser', (e, url: unknown) => fromBoard(e) && typeof url === 'string' ? askAppBrowser('/open', { url }) : false);
  ipcMain.handle('desktop:pick-folder', async e => {
    if (!fromBoard(e) || !win) return null;
    const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return picked.canceled ? null : picked.filePaths[0] ?? null;
  });
  ipcMain.on('desktop:set-waiting', (e, n: unknown) => {
    if (!fromBoard(e) || typeof n !== 'number' || !Number.isInteger(n) || n < 0) return;
    if (process.platform === 'win32') {
      const pixels = waitingIcon(n);
      win?.setOverlayIcon(pixels ? nativeImage.createFromBitmap(pixels, { width: 16, height: 16 }) : null, n ? `${n} waiting` : '');
    } else app.setBadgeCount(n);
    tray?.setToolTip(n ? `Runner Next: ${n} waiting for you` : 'Runner Next');
    if (process.platform === 'darwin') tray?.setTitle(n ? String(n) : '');
  });
  ipcMain.on('desktop:show', e => { if (fromBoard(e)) show(); });

  app.on('open-url', (e, url) => { e.preventDefault(); openLink(url); });
  app.on('second-instance', (_e, argv) => {
    show();
    const link = linkFromArgv(argv);
    if (link) openLink(link);
  });
  app.on('activate', show);
  app.on('before-quit', event => {
    const child = appBrowser;
    if (process.platform !== 'win32' || !child || child.exitCode !== null) {
      quitting = true;
      child?.kill();
      return;
    }
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    // On Windows kill() is immediate. Let Chromium persist the new sign-in first.
    const fallback = setTimeout(() => child.kill(), 4000);
    child.once('exit', () => { clearTimeout(fallback); app.quit(); });
    if (child.connected) child.send('quit', error => { if (error) child.kill(); });
    else child.kill();
  });
  // The app browser serves agents while the board's window is closed, so the app stays wherever it has a Dock or a tray.
  app.on('window-all-closed', () => { if (!staysWithoutWindows(process.platform, tray !== null) && !quitting) app.quit(); });

  void app.whenReady().then(() => {
    const allowed = (origin: string | undefined, permission: string) => originOf(origin) === WEB_ORIGIN && BOARD_PERMISSIONS.includes(permission);
    session.defaultSession.setPermissionRequestHandler((wc, permission, allow) => allow(allowed(wc.getURL(), permission)));
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed(origin, permission));
    // Run from the repository the Dock would show the stock Electron icon; Dock icons keep a margin around the tile.
    if (process.platform === 'darwin') app.dock?.setIcon(logoImage(512, { inset: 0.1 }));
    try {
      tray = new Tray(trayIcon());
      tray.setToolTip('Runner Next');
      if (trayClickOpens(process.platform)) tray.on('click', show);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open Runner Next', click: show },
        { label: 'Open App browser', click: () => void askAppBrowser('/show') },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() },
      ]));
    } catch (e) {
      // A Linux desktop without a tray: the window does the same work, and the app quits with it.
      process.stderr.write(`no tray icon: ${(e as Error).message}\n`);
    }
    openWindow();
    setInterval(() => void checkBuild(), BUILD_CHECK_MS);
    // Started with the app, so a check or a question finds the app browser without anyone opening it first.
    void ensureAppBrowser();
  });
}
