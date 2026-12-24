import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isAbsolute } from 'node:path';

export interface ControlActions {
  /** Opens a tab for an agent's session on its waiting page; what the tab downloads is saved in `downloadsDir`. */
  openAgentTab(title: string, downloadsDir: string | null): { tabId: string; marker: string };
  markDone(tabId: string): boolean;
  openUrl(url: string): void;
  show(): void;
}

const MAX_BODY = 10 * 1024;

const WAITING = `<!doctype html><meta charset="utf-8"><title>Waiting for the agent</title>
<body style="margin:0;display:grid;place-items:center;height:100vh;font:15px system-ui,sans-serif;color:#60646c;background:#f9f9fb">
<main style="text-align:center"><p>Waiting for the agent to open a page in this tab… <span id="t" style="font-variant-numeric:tabular-nums"></span></p>
<p id="slow" hidden>This is taking longer than usual. The job's Terminal, under More, shows what the agent is doing.</p></main>
<script>const t0 = Date.now(); setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000);
t.textContent = s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's'; slow.hidden = s < 90; }, 1000);</script>`;

const sameToken = (given: string, token: string) => {
  const [a, b] = [Buffer.from(given), Buffer.from(token)];
  return a.length === b.length && timingSafeEqual(a, b);
};

function readBody(req: IncomingMessage): Promise<{ tooLarge: true } | { json: Record<string, unknown> | null }> {
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); });
    req.on('end', () => {
      if (size > MAX_BODY) return resolve({ tooLarge: true });
      try {
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        resolve({ json: value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null });
      } catch {
        resolve({ json: null });
      }
    });
  });
}

const isWebUrl = (url: unknown): url is string => {
  try { return typeof url === 'string' && ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; }
};

/**
 * The app browser's own port, on 127.0.0.1: the runner asks it for a tab and the board's window asks it to open an
 * address, each with the token from desktop.json. The waiting page needs none: it says nothing.
 */
export function controlServer(token: string, actions: ControlActions): Server {
  const send = (res: ServerResponse, status: number, body: unknown = {}) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  return createServer((req, res) => void (async () => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (req.method === 'GET') {
      if (!/^\/waiting\/[A-Za-z0-9-]{1,64}$/.test(path)) return send(res, 404);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return void res.end(WAITING);
    }
    if (req.method !== 'POST') return send(res, 404);
    if (!sameToken((req.headers.authorization ?? '').replace(/^Bearer /, ''), token)) return send(res, 401);
    const body = await readBody(req);
    if ('tooLarge' in body) return send(res, 413);
    if (!body.json) return send(res, 400);
    const done = /^\/tabs\/([A-Za-z0-9-]{1,64})\/done$/.exec(path);
    if (done) return send(res, actions.markDone(done[1]!) ? 200 : 404);
    if (path === '/tabs') {
      const { title, downloadsDir = null } = body.json;
      if (typeof title !== 'string' || !title.trim()) return send(res, 400);
      if (downloadsDir !== null && (typeof downloadsDir !== 'string' || !isAbsolute(downloadsDir))) return send(res, 400);
      return send(res, 200, actions.openAgentTab(title.slice(0, 200), downloadsDir));
    }
    if (path === '/open') {
      if (!isWebUrl(body.json.url)) return send(res, 400);
      actions.openUrl(body.json.url);
      return send(res, 200);
    }
    if (path === '/show') {
      actions.show();
      return send(res, 200);
    }
    send(res, 404);
  })());
}
