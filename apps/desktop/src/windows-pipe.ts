import { createServer } from 'node:http';
import { once } from 'node:events';
import type { Readable, Writable } from 'node:stream';
import { timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';

// MXC permits loopback for test runners. Chromium's own TCP listener has no authentication.
// Each trusted DevTools MCP client gets a separate, flattened browser session on the private pipe.
export async function servePipe(input: Writable, output: Readable, key: () => string | undefined, port = 0) {
  const server = createServer((_req, res) => { res.writeHead(401).end(); });
  const sockets = new WebSocketServer({ noServer: true });
  const owners = new Map<string, WebSocket>();
  const roots = new Map<WebSocket, string>();
  const attaching = new Map<number, (root: string | undefined) => void>();
  let next = 0;
  const send = (msg: object) => input.write(JSON.stringify(msg) + '\0');
  const detach = (sessionId: string) => send({ id: ++next, method: 'Target.detachFromTarget', params: { sessionId } });
  server.on('upgrade', (req, socket, head) => {
    const token = key();
    const expected = Buffer.from('Bearer ' + token);
    const actual = Buffer.from(req.headers.authorization ?? '');
    if (!token || req.headers.origin || expected.length !== actual.length || !timingSafeEqual(actual, expected)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => {
      const waiting: Record<string, unknown>[] = [];
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        const root = roots.get(ws);
        roots.delete(ws);
        for (const [id, owner] of owners) if (owner === ws) owners.delete(id);
        if (root && !input.destroyed) detach(root);
      });
      const forward = (msg: Record<string, unknown>) => {
        const root = roots.get(ws);
        if (!root) { waiting.push(msg); return; }
        const sessionId = String(msg.sessionId ?? root);
        if (owners.get(sessionId) !== ws) return;
        send({ ...msg, sessionId });
      };
      ws.on('message', data => {
        try { forward(JSON.parse(data.toString())); } catch { ws.close(1003); }
      });
      attaching.set(++next, root => {
        if (!root) return ws.close(1011);
        if (ws.readyState !== WebSocket.OPEN) return void detach(root);
        roots.set(ws, root);
        owners.set(root, ws);
        for (const msg of waiting.splice(0)) forward(msg);
      });
      send({ id: next, method: 'Target.attachToBrowserTarget' });
    });
  });
  let pending = '';
  output.setEncoding('utf8').on('data', (chunk: string) => {
    const messages = (pending + chunk).split('\0');
    pending = messages.pop()!;
    for (const line of messages) {
      if (!line) continue;
      const msg = JSON.parse(line);
      if (!msg.sessionId) {
        attaching.get(msg.id)?.(msg.result?.sessionId);
        attaching.delete(msg.id);
        continue;
      }
      const ws = owners.get(msg.sessionId);
      if (!ws) continue;
      if (msg.method === 'Target.attachedToTarget') owners.set(msg.params.sessionId, ws);
      if (msg.method === 'Target.detachedFromTarget') owners.delete(msg.params.sessionId);
      if (roots.get(ws) === msg.sessionId) delete msg.sessionId;
      ws.send(JSON.stringify(msg));
    }
  });
  function close() {
    for (const ws of sockets.clients) ws.terminate();
    server.close();
  }
  input.on('error', close);
  output.on('error', close);
  output.on('close', close);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return { port: (server.address() as { port: number }).port, close };
}
