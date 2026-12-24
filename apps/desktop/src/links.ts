/** The job a `runner-next://job/<id>` link names; null for anything else, so a link can open a job and nothing more. */
export function parseJobLink(link: string): string | null {
  return /^runner-next:\/\/job\/([A-Za-z0-9-]{1,64})\/?$/.exec(link)?.[1] ?? null;
}

export const jobRoute = (webUrl: string, jobId: string): string => `${webUrl}/#/jobs/${jobId}`;

/** On Windows and Linux a link arrives as an argument of a second launch. */
export const linkFromArgv = (argv: string[]): string | null => argv.find(a => a.startsWith('runner-next://')) ?? null;

/** Where the board's window sends a link: its own pages stay, the web and mail go to the default browser, nothing else opens. */
export function linkTarget(url: string, webUrl: string): 'inside' | 'outside' | 'refuse' {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return 'refuse'; }
  if (parsed.origin === new URL(webUrl).origin) return 'inside';
  return ['http:', 'https:', 'mailto:'].includes(parsed.protocol) ? 'outside' : 'refuse';
}

/** The address a line typed in the app browser's bar means; null when it is not a web address. */
export function addressFor(typed: string): string | null {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(text);
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `${local ? 'http' : 'https'}://${text}`);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** Whether the app stays when its last window closes: in the Dock on macOS, in the tray elsewhere, and not where there is neither. */
export const staysWithoutWindows = (platform: NodeJS.Platform, hasTray: boolean): boolean => platform === 'darwin' || hasTray;

/**
 * Whether closing the board's window hides it (plan 75). The page has the sign-in and the rules for what to tell, so it
 * goes on in the background and its notifications arrive.
 */
export const closeHides = (a: { platform: NodeJS.Platform; hasTray: boolean; quitting: boolean; showsBoard: boolean }): boolean =>
  !a.quitting && a.showsBoard && staysWithoutWindows(a.platform, a.hasTray);

/** Whether a click on the tray icon opens the window. On macOS a click opens the icon's menu, as menu bar icons do. */
export const trayClickOpens = (platform: NodeJS.Platform): boolean => platform !== 'darwin';

/**
 * Whether this app asks the system for `runner-next://` links. Run from the repository it is the stock Electron app:
 * on macOS every such copy has one identity and the system opens whichever it likes, and Linux needs an installed
 * launcher. Windows records the whole command line, so there it works from the repository too.
 */
export const claimsLinks = (platform: NodeJS.Platform, packaged: boolean): boolean => packaged || platform === 'win32';

/**
 * Whether the app browser is started again after it stopped by itself. Without it checks and questions go to Chrome
 * until someone opens the app browser; one that stops within half a minute cannot run, and is not started in a loop.
 */
export const restartsAppBrowser = (ranMs: number, quitting: boolean): boolean => !quitting && ranMs >= 30_000;
