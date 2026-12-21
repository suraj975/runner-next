import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopFile, readAppBrowser } from './app-browser.js';

/** The desktop app as this runner sees it (board 42): open now, and whether it opens at sign-in (macOS only, else null). */
export interface DesktopState { open: boolean; atSignIn: boolean | null }

/** What the runner needs to see and open the desktop app; a fake in tests. */
export interface DesktopHost {
  platform: NodeJS.Platform;
  /** The Runner Next home, where `desktop.json` and the sign-in choice are kept. */
  home: string;
  appDir: string;
  /** The Electron binary of this checkout; null when Electron is not installed. */
  electron: string | null;
  launchAgents: string;
  env: Record<string, string | undefined>;
  isOpen: () => boolean;
  spawn: (command: string, args: string[], env: Record<string, string>) => void;
}

export class DesktopError extends Error {
  constructor(public readonly code: 'desktop_not_here' | 'desktop_at_sign_in_unsupported', message: string) {
    super(message);
  }
}

const LABEL = 'dev.runner-next.desktop';
/** The app finds Node and its sign-in by itself; it gets none of the runner's tokens. */
const PLAIN_ENV = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LANG', 'TMPDIR', 'RUNNER_NEXT_HOME', 'NVM_DIR',
  'USERPROFILE', 'USERNAME', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'SystemDrive', 'windir', 'TEMP', 'TMP', 'HOMEDRIVE', 'HOMEPATH',
  'ProgramFiles', 'ProgramData', 'PATHEXT', 'ComSpec'];

const plistPath = (h: DesktopHost) => join(h.launchAgents, `${LABEL}.plist`);
const choicePath = (h: DesktopHost) => join(h.home, 'desktop-at-sign-in');
const here = (h: DesktopHost) => (h.platform === 'darwin' || h.platform === 'win32') && h.electron !== null && existsSync(join(h.appDir, 'dist', 'main.js'));

export function desktopState(h: DesktopHost): DesktopState | null {
  if (!here(h)) return null;
  return { open: h.isOpen(), atSignIn: h.platform === 'darwin' ? existsSync(plistPath(h)) : null };
}

export function openDesktop(h: DesktopHost): void {
  if (!here(h)) throw new DesktopError('desktop_not_here', 'This runner cannot open the desktop app: it is not built in its checkout, or the system is not macOS or Windows.');
  if (h.isOpen()) return;
  h.spawn(h.electron!, [h.appDir], Object.fromEntries(PLAIN_ENV.flatMap(k => h.env[k] ? [[k, h.env[k]!]] : [])));
}

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function setAtSignIn(h: DesktopHost, on: boolean): void {
  if (h.platform !== 'darwin' || h.electron === null) throw new DesktopError('desktop_at_sign_in_unsupported', 'Opening the desktop app at sign-in is set up on macOS only.');
  mkdirSync(h.home, { recursive: true });
  writeFileSync(choicePath(h), on ? 'on\n' : 'off\n');
  if (!on) {
    rmSync(plistPath(h), { force: true });
    return;
  }
  const env = h.env.RUNNER_NEXT_HOME ? `<key>EnvironmentVariables</key><dict><key>RUNNER_NEXT_HOME</key><string>${xml(h.env.RUNNER_NEXT_HOME)}</string></dict>\n` : '';
  mkdirSync(h.launchAgents, { recursive: true });
  writeFileSync(plistPath(h), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array><string>${xml(h.electron)}</string><string>${xml(h.appDir)}</string></array>
${env}<key>RunAtLoad</key><true/>
<key>ProcessType</key><string>Interactive</string>
</dict></plist>
`);
}

/** The first time the app is seen open on macOS, with no choice made, it is set to open at sign-in. */
export function defaultAtSignIn(h: DesktopHost): void {
  if (h.platform !== 'darwin' || existsSync(choicePath(h)) || !here(h) || !h.isOpen()) return;
  setAtSignIn(h, true);
}

export type DesktopRequest = { id: string } & ({ kind: 'open' } | { kind: 'atSignIn'; on: boolean });
export type DesktopAnswer = { ok: true } | { ok: false; code: string; error: string };

/** Does what the board asked of the desktop app and answers each request. */
export async function takeDesktopRequests(d: {
  client: { desktopRequests(): Promise<DesktopRequest[]>; answerDesktopRequest(id: string, body: DesktopAnswer): Promise<void> };
  host: DesktopHost; log: (line: string) => void;
}): Promise<void> {
  for (const r of await d.client.desktopRequests()) {
    let answer: DesktopAnswer = { ok: true };
    try {
      if (r.kind === 'open') openDesktop(d.host);
      else setAtSignIn(d.host, r.on);
      d.log(r.kind === 'open' ? 'desktop app: opened at the board\'s request' : `desktop app: open at sign-in ${r.on ? 'on' : 'off'}`);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      answer = { ok: false, code: e instanceof DesktopError ? e.code : 'desktop_failed', error };
      d.log(`desktop app: ${error}`);
    }
    await d.client.answerDesktopRequest(r.id, answer);
  }
}

/** This checkout's Electron binary; null when it is not installed. */
function electronBinary(): string | null {
  try {
    const bin = createRequire(import.meta.url)('electron') as unknown;
    return typeof bin === 'string' && existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
}

export function realDesktopHost(env: Record<string, string | undefined>): DesktopHost {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const home = env.RUNNER_NEXT_HOME || join(homedir(), '.runner-next');
  return {
    platform: process.platform, home, appDir: join(root, 'apps', 'desktop'), electron: electronBinary(),
    launchAgents: join(homedir(), 'Library', 'LaunchAgents'), env,
    isOpen: () => readAppBrowser(desktopFile(env, homedir())) !== null,
    // A process group of its own, so a restart of the runner leaves the app open.
    spawn: (command, args, childEnv) => { spawn(command, args, { env: childEnv, detached: true, stdio: 'ignore' }).unref(); },
  };
}
