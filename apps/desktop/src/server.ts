import { join } from 'node:path';

// The addresses `npm start` uses (scripts/start-setup.mjs); a test holds the two together.
export const CONTROL_PLANE_URL = 'http://127.0.0.1:4100';
export const WEB_URL = 'http://127.0.0.1:5173';

export type StartState = { kind: 'running' } | { kind: 'stopped'; node: string } | { kind: 'no_node' };

/** True when the control plane and the web UI both answer. */
export async function healthy(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const [cp, web] = await Promise.all([`${CONTROL_PLANE_URL}/healthz`, `${WEB_URL}/`].map(url => fetchFn(url, { signal: AbortSignal.timeout(3000) })));
    return cp!.ok && web!.ok;
  } catch {
    return false;
  }
}

export async function startState(d: { healthy: () => Promise<boolean>; findNode: () => string | null }): Promise<StartState> {
  if (await d.healthy()) return { kind: 'running' };
  const node = d.findNode();
  return node ? { kind: 'stopped', node } : { kind: 'no_node' };
}

export interface Command { file: string; args: string[]; cwd: string }

/** What `npm start` runs, without opening a browser: the window is the browser. */
export const startCommand = (node: string, root: string): Command => ({ file: node, args: [join(root, 'scripts', 'start.mjs'), '--no-open'], cwd: root });

/** `npm run open -- --print`: a one-time sign-in link on its last line. */
export const signInLinkCommand = (node: string, root: string): Command => ({ file: node, args: [join(root, 'scripts', 'open.mjs'), '--print'], cwd: root });
