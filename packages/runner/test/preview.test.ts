import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { PreviewManager, portInUse } from '../src/preview.js';
import { tempDir } from './gitutil.js';

const managers: PreviewManager[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const m of managers.splice(0)) await m.stopAll();
  for (const s of servers.splice(0)) await new Promise(r => s.close(r));
});

const freePort = () => new Promise<number>(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
const serverCommand = (port: number, delayMs = 200) =>
  `node -e "setTimeout(() => require('http').createServer((q, s) => s.end('preview ok')).listen(${port}, '127.0.0.1', () => console.log('ready')), ${delayMs})"`;

const app = (a: { name?: string; command: string; port: number; path: string; startTimeoutSeconds: number }) => ({ name: 'admin', changedPaths: [], ...a });

function events() {
  const got: Record<string, string[]> = { ready: [], failed: [], exited: [] };
  const holders: Array<{ jobId: string; app: string } | undefined> = [];
  return {
    got, holders,
    on: {
      ready: (u: string) => got.ready!.push(u), exited: (d: string) => got.exited!.push(d),
      failed: (r: string, d: string, holder?: { jobId: string; app: string }) => { got.failed!.push(`${r}: ${d}`); holders.push(holder); },
    },
  };
}

describe('PreviewManager', () => {
  it('starts the command in the job folder, says ready with the URL, and stops the whole process group', async () => {
    const port = await freePort();
    const m = new PreviewManager();
    managers.push(m);
    const { got, on } = events();
    await m.start('job-1', tempDir('rn-wt-'), app({ command: serverCommand(port), port, path: '/en/requests', startTimeoutSeconds: 10 }), process.env, on);
    expect(got.ready).toEqual([`http://localhost:${port}/en/requests`]);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('preview ok');
    await m.stop('job-1');
    expect(m.running('job-1', 'admin')).toBe(false);
    expect(await portInUse(port)).toBe(false);
    expect(got.exited).toEqual([]);
  });

  it('says which setting runs, so a changed environment can be restarted', async () => {
    const port = await freePort();
    const m = new PreviewManager();
    managers.push(m);
    const { on } = events();
    const setting = app({ command: serverCommand(port), port, path: '/', startTimeoutSeconds: 10 });
    expect(m.current('job-1', 'admin')).toBeNull();
    await m.start('job-1', tempDir('rn-wt-'), setting, process.env, on);
    expect(m.current('job-1', 'admin')).toEqual({ command: setting.command, port, path: '/', ready: true });
    expect(m.current('job-1', 'portal')).toBeNull();
  });

  it('refuses a port someone else holds and never touches that process', async () => {
    const port = await freePort();
    const mine = createServer((_q, s) => s.end('the operator\'s own dev server'));
    servers.push(mine);
    await new Promise<void>(r => mine.listen(port, '127.0.0.1', () => r()));
    const m = new PreviewManager();
    managers.push(m);
    const { got, holders, on } = events();
    const asked = Date.now();
    await m.start('job-1', tempDir('rn-wt-'), app({ command: serverCommand(port), port, path: '/', startTimeoutSeconds: 5 }), process.env, on);
    expect(got.failed[0]).toMatch(new RegExp(`^port_in_use: port ${port} is in use by pid \\d+`));
    expect(holders).toEqual([undefined]);
    // Nothing of this runner's will free the port, so the start does not wait for it.
    expect(Date.now() - asked).toBeLessThan(5000);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('the operator\'s own dev server');
  });

  it('names the other job when its own preview holds the port, in words and as the holder', async () => {
    const port = await freePort();
    const m = new PreviewManager(() => {}, 300);
    managers.push(m);
    await m.start('job-1', tempDir('rn-wt-'), app({ command: serverCommand(port), port, path: '/', startTimeoutSeconds: 10 }), process.env, events().on);
    const { got, holders, on } = events();
    await m.start('job-2', tempDir('rn-wt-'), app({ command: serverCommand(port), port, path: '/', startTimeoutSeconds: 10 }), process.env, on);
    expect(got.failed[0]).toBe(`port_in_use: port ${port} is in use by the admin preview of job job-1; stop it and start the preview again`);
    expect(holders).toEqual([{ jobId: 'job-1', app: 'admin' }]);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('preview ok');
  });

  it('a start asked for while the other job\'s app is being stopped waits for the port and then runs', async () => {
    const port = await freePort();
    const m = new PreviewManager(() => {}, 8000);
    managers.push(m);
    await m.start('job-1', tempDir('rn-wt-'), app({ command: serverCommand(port), port, path: '/', startTimeoutSeconds: 10 }), process.env, events().on);
    const { got, on } = events();
    const second = m.start('job-2', tempDir('rn-wt-'), app({ command: serverCommand(port), port, path: '/', startTimeoutSeconds: 10 }), process.env, on);
    await new Promise(r => setTimeout(r, 400));
    await m.stop('job-1', 'admin');
    await second;
    expect(got.failed).toEqual([]);
    expect(got.ready).toEqual([`http://localhost:${port}/`]);
    expect(m.apps('job-1')).toEqual([]);
  });

  it('waits while the stopped app\'s server still holds the port after its shell has exited', async () => {
    const port = await freePort();
    // The shell dies on SIGTERM at once; the server it started keeps the port for 800 ms more.
    const lingering = `node -e "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 800)); require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')"; true`;
    const m = new PreviewManager(() => {}, 8000);
    managers.push(m);
    await m.start('job-1', tempDir('rn-wt-'), app({ command: lingering, port, path: '/', startTimeoutSeconds: 10 }), process.env, events().on);
    const { got, on } = events();
    const second = m.start('job-2', tempDir('rn-wt-'), app({ command: serverCommand(port), port, path: '/', startTimeoutSeconds: 10 }), process.env, on);
    await new Promise(r => setTimeout(r, 300));
    await m.stop('job-1', 'admin');
    await second;
    expect(got.failed).toEqual([]);
    expect(got.ready).toEqual([`http://localhost:${port}/`]);
  });

  it('runs two apps of one job side by side; each stops by itself, and stopping the job stops both', async () => {
    const [a, b] = [await freePort(), await freePort()];
    const m = new PreviewManager();
    managers.push(m);
    const admin = events();
    const portal = events();
    const worktree = tempDir('rn-wt-');
    await m.start('job-1', worktree, app({ name: 'admin', command: serverCommand(a), port: a, path: '/', startTimeoutSeconds: 10 }), process.env, admin.on);
    await m.start('job-1', worktree, app({ name: 'portal', command: serverCommand(b), port: b, path: '/en', startTimeoutSeconds: 10 }), process.env, portal.on);
    expect(admin.got.ready).toEqual([`http://localhost:${a}/`]);
    expect(portal.got.ready).toEqual([`http://localhost:${b}/en`]);
    expect(m.apps('job-1')).toEqual(['admin', 'portal']);
    expect(m.apps('job-2')).toEqual([]);
    await m.stop('job-1', 'admin');
    expect(await portInUse(a)).toBe(false);
    expect(await portInUse(b)).toBe(true);
    expect(m.apps('job-1')).toEqual(['portal']);
    await m.start('job-1', worktree, app({ name: 'admin', command: serverCommand(a), port: a, path: '/', startTimeoutSeconds: 10 }), process.env, admin.on);
    await m.stop('job-1');
    expect(await portInUse(a)).toBe(false);
    expect(await portInUse(b)).toBe(false);
    expect(m.apps('job-1')).toEqual([]);
    expect([...admin.got.exited, ...portal.got.exited, ...admin.got.failed, ...portal.got.failed]).toEqual([]);
  });

  it('stop returns only once the port is free, even when the shell exits before the server it started', async () => {
    const port = await freePort();
    const m = new PreviewManager();
    managers.push(m);
    const slowServer = `node -e "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 500)); require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')"; true`;
    await m.start('job-1', tempDir('rn-wt-'), app({ command: slowServer, port, path: '/', startTimeoutSeconds: 10 }), process.env, events().on);
    await m.stop('job-1', 'admin');
    expect(await portInUse(port)).toBe(false);
  });

  it('a command that exits before the port answers fails with its output; one that dies later is reported', async () => {
    const port = await freePort();
    const m = new PreviewManager();
    managers.push(m);
    const a = events();
    await m.start('job-1', tempDir('rn-wt-'), app({ command: 'echo "missing .env"; exit 3', port, path: '/', startTimeoutSeconds: 5 }), process.env, a.on);
    expect(a.got.failed[0]).toMatch(/^exited: exit 3\nmissing \.env/);
    const b = events();
    await m.start('job-2', tempDir('rn-wt-'), app({ command: `${serverCommand(port)} & sleep 1; kill %1; exit 1`, port, path: '/', startTimeoutSeconds: 5 }), process.env, b.on);
    expect(b.got.ready).toHaveLength(1);
    await new Promise(r => setTimeout(r, 1500));
    expect(b.got.exited[0]).toMatch(/^exit 1/);
  });

  it('times out when the port never answers', async () => {
    const port = await freePort();
    const m = new PreviewManager();
    managers.push(m);
    const { got, on } = events();
    await m.start('job-1', tempDir('rn-wt-'), app({ command: 'sleep 30', port, path: '/', startTimeoutSeconds: 1 }), process.env, on);
    expect(got.failed[0]).toMatch(/^start_timeout: port \d+ did not answer within 1s/);
    expect(m.running('job-1', 'admin')).toBe(false);
  });

  const slowPageCommand = (port: number, answerAfterMs: number) =>
    `node -e "require('http').createServer((q, s) => setTimeout(() => s.end('page'), ${answerAfterMs})).listen(${port}, '127.0.0.1')"`;

  it('is ready when the page answers, not when the port opens', async () => {
    const port = await freePort();
    const m = new PreviewManager();
    managers.push(m);
    const { got, on } = events();
    const started = Date.now();
    await m.start('job-1', tempDir('rn-wt-'), app({ command: slowPageCommand(port, 1500), port, path: '/en', startTimeoutSeconds: 10 }), process.env, on);
    expect(got.ready).toEqual([`http://localhost:${port}/en`]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
  });

  it('times out, naming the page, when the port opens and the page never answers', async () => {
    const port = await freePort();
    const m = new PreviewManager();
    managers.push(m);
    const { got, on } = events();
    await m.start('job-1', tempDir('rn-wt-'), app({ command: slowPageCommand(port, 60_000), port, path: '/en', startTimeoutSeconds: 2 }), process.env, on);
    expect(got.ready).toEqual([]);
    expect(got.failed[0]).toMatch(new RegExp(`^start_timeout: port ${port} is open but http://localhost:${port}/en did not answer within 2s`));
    expect(m.running('job-1', 'admin')).toBe(false);
  });

  it('a page that answers with an error or a redirect still counts as ready', async () => {
    const port = await freePort();
    const m = new PreviewManager();
    managers.push(m);
    const { got, on } = events();
    const command = `node -e "require('http').createServer((q, s) => { s.writeHead(307, { location: 'https://sign-in.invalid/' }); s.end(); }).listen(${port}, '127.0.0.1')"`;
    await m.start('job-1', tempDir('rn-wt-'), app({ command, port, path: '/', startTimeoutSeconds: 5 }), process.env, on);
    expect(got.ready).toEqual([`http://localhost:${port}/`]);
  });
});
