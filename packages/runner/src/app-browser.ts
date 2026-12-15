import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The desktop app's browser (plan 53), as it describes itself in `desktop.json` while it runs. */
export interface AppBrowser { cdpPort: number; controlPort: number; token: string }

/** A tab the app opened for one session: where Chrome DevTools MCP attaches, and the marker in the tab's address. */
export interface AgentTab { browserUrl: string; marker: string; done(): Promise<void> }

export const desktopFile = (env: Record<string, string | undefined>, osHome: string): string =>
  join(env.RUNNER_NEXT_HOME || join(osHome, '.runner-next'), 'desktop.json');

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** The running app's ports and token; null with no file, a damaged one, or one left by an app that has gone. */
export function readAppBrowser(file: string, alive: (pid: number) => boolean = pidAlive): AppBrowser | null {
  try {
    const { pid, cdpPort, controlPort, token } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (typeof pid !== 'number' || typeof cdpPort !== 'number' || typeof controlPort !== 'number' || typeof token !== 'string' || !token) return null;
    return alive(pid) ? { cdpPort, controlPort, token } : null;
  } catch {
    return null;
  }
}

/**
 * Asks the app for a tab of the session's own; null when the app does not answer, so the session uses Chrome instead.
 * `downloadsDir`: where the tab saves what it downloads, with no file dialog.
 */
export async function openAgentTab(b: AppBrowser, title: string, fetchFn: typeof fetch = fetch, downloadsDir?: string): Promise<AgentTab | null> {
  const control = `http://127.0.0.1:${b.controlPort}`;
  const post = (path: string, body?: unknown) => fetchFn(`${control}${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${b.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(5000),
  });
  try {
    const res = await post('/tabs', { title, ...(downloadsDir ? { downloadsDir } : {}) });
    const tab = res.ok ? await res.json() as { tabId?: string; marker?: string } : null;
    if (!tab?.tabId || !tab.marker) return null;
    return { browserUrl: `http://127.0.0.1:${b.cdpPort}`, marker: tab.marker, done: async () => { await post(`/tabs/${tab.tabId}/done`).catch(() => {}); } };
  } catch {
    return null;
  }
}
