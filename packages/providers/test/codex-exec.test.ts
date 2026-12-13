import { describe, it, expect } from 'vitest';
import { tmpdir } from 'node:os';
import { CodexAdapter, codexCommandExec, type CodexProcess } from '../src/codex.js';

type Json = Record<string, any>;
class FakeAppServer implements CodexProcess {
  sent: Json[] = [];
  env: Record<string, string> = {};
  args: string[] = [];
  killed = false;
  private line: (l: string) => void = () => {};
  constructor(private readonly onRequest: (m: Json, srv: FakeAppServer) => void) {}
  write(l: string) { const m = JSON.parse(l); this.sent.push(m); this.onRequest(m, this); }
  onLine(cb: (l: string) => void) { this.line = cb; }
  onExit() {}
  kill() { this.killed = true; }
  emit(m: Json) { this.line(JSON.stringify(m)); }
}

const exec = (onExec: (m: Json, srv: FakeAppServer) => void) => {
  const srv = new FakeAppServer((m, s) => {
    if (m.method === 'initialize') s.emit({ id: m.id, result: {} });
    if (m.method === 'command/exec') onExec(m, s);
  });
  const spawn = (env: Record<string, string>, args: string[]) => { srv.env = env; srv.args = args; return srv; };
  return { srv, spawn };
};

describe('one command through the Codex app-server', () => {
  it('runs the command under the given arguments and profile, and stops the server', async () => {
    const { srv, spawn } = exec((m, s) => s.emit({ id: m.id, result: { exitCode: 0, stdout: 'ok\n', stderr: '' } }));
    const r = await codexCommandExec({
      codexHome: '/h', spawn, configArgs: ['-c', 'windows.sandbox="mxc"'], profileArgs: ['-c', 'default_permissions="runner-next"'],
      argv: ['sh.exe', '-c', 'echo ok'], cwd: '/w', env: { A: '1' }, timeoutMs: 5000, maxOutputBytes: 100,
    });
    expect(r).toMatchObject({ exitCode: 0, stdout: 'ok\n', stderr: '', timedOut: false });
    expect(srv.args).toEqual(['-c', 'windows.sandbox="mxc"', '-c', 'default_permissions="runner-next"']);
    expect(srv.env.CODEX_HOME).toBe('/h');
    expect(srv.sent.find(m => m.method === 'command/exec')!.params).toEqual({
      permissionProfile: 'runner-next', command: ['sh.exe', '-c', 'echo ok'], cwd: '/w', env: { A: '1' }, timeoutMs: 5000, outputBytesCap: 100,
    });
    expect(srv.killed).toBe(true);
  });

  it('starts the app-server with the environment it is given, since a command gets the server\'s environment too', async () => {
    const { srv, spawn } = exec((m, s) => s.emit({ id: m.id, result: { exitCode: 0, stdout: '', stderr: '' } }));
    process.env.RN_TEST_SERVER_ONLY = 'secret';
    try {
      await codexCommandExec({ codexHome: '/h', spawn, configArgs: [], profileArgs: [], argv: ['x'], cwd: '/w', env: { A: '1' }, serverEnv: { PATH: 'p', A: '1' }, timeoutMs: 5000, maxOutputBytes: 10 });
      expect(srv.env).toEqual({ PATH: 'p', A: '1', CODEX_HOME: '/h' });
    } finally {
      delete process.env.RN_TEST_SERVER_ONLY;
    }
  });

  it('reports exit 124 as a timeout, the app-server\'s convention', async () => {
    const { spawn } = exec((m, s) => s.emit({ id: m.id, result: { exitCode: 124, stdout: '', stderr: '' } }));
    const r = await codexCommandExec({ codexHome: '/h', spawn, configArgs: [], profileArgs: [], argv: ['x'], cwd: '/w', timeoutMs: 10, maxOutputBytes: 10 });
    expect(r.timedOut).toBe(true);
  });

  it('gives up when the app-server does not answer, and stops it', async () => {
    const { srv, spawn } = exec(() => {});
    await expect(codexCommandExec({ codexHome: '/h', spawn, configArgs: [], profileArgs: [], argv: ['x'], cwd: '/w', timeoutMs: 10, maxOutputBytes: 10, graceMs: 20 }))
      .rejects.toThrow(/did not answer/);
    expect(srv.killed).toBe(true);
  });
});

describe('extra Codex configuration for every app-server', () => {
  it('comes before the session\'s own arguments', async () => {
    const srv = new FakeAppServer((m, s) => { if (m.method === 'initialize') s.emit({ id: m.id, result: {} }); if (m.method === 'model/list') s.emit({ id: m.id, result: { data: [] } }); });
    const adapter = new CodexAdapter({ codexHome: tmpdir(), configArgs: ['-c', 'windows.sandbox="mxc"'], spawn: (env, args) => { srv.args = args; return srv; } });
    await adapter.models();
    expect(srv.args).toEqual(['-c', 'windows.sandbox="mxc"']);
  });
  it('rejects once, without crashing, when codex cannot be started', async () => {
    await expect(codexCommandExec({
      codexHome: tmpdir(), command: 'runner-next-no-such-codex', configArgs: [], profileArgs: [], argv: ['x'], cwd: tmpdir(), timeoutMs: 5000, maxOutputBytes: 64,
    })).rejects.toThrow(/codex could not start: .*ENOENT/);
  });
});
