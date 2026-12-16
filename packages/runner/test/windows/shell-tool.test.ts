import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { codexPermissionArgs, type CodexProcess, type SessionOptions } from '@runner-next/providers';
import { mxcSandbox, mxcShellConfig, MXC_CONFIG, type SandboxRun } from '../../src/windows/sandbox.js';
import { findPowerShell, powerShellArgs } from '../../src/windows/powershell.js';
import { shellTool } from '../../src/windows/shell-tool.js';
import { windowsSession } from '../../src/windows/session.js';
import { findGitBash } from '../../src/windows/git-bash.js';

const worktree = 'C:\\data\\jobs\\j1\\worktree';
const tmp = 'C:\\data\\jobs\\j1\\tmp';

function recorder(result = { exitCode: 0, stdout: 'out', stderr: '', durationMs: 1, timedOut: false }) {
  const runs: SandboxRun[] = [];
  return { runs, sandbox: { run: async (r: SandboxRun) => { runs.push(r); return result; } } };
}

describe('the shell tool', () => {
  const base = { cwd: worktree, deniedRead: ['C:\\Users\\user\\.ssh'], env: { PATH: 'x' }, allowedDomains: ['api.nuget.org'], check: () => ({ allow: true as const }) };

  it('runs a read phase with nothing writable and a write phase with the worktree and temp folder, both with the job\'s sites', async () => {
    for (const [access, writable] of [['read', []], ['write', [worktree, tmp]]] as const) {
      const { runs, sandbox } = recorder();
      await shellTool({ ...base, sandbox, access, writable: [worktree, tmp] }).handler({ command: 'npm test' });
      expect(runs[0]).toMatchObject({ command: 'npm test', cwd: worktree, writable, deniedRead: base.deniedRead, env: base.env, allowedDomains: ['api.nuget.org'] });
    }
  });

  it('asks the policy first and runs nothing it refuses', async () => {
    const { runs, sandbox } = recorder();
    const calls: unknown[] = [];
    const tool = shellTool({ ...base, sandbox, access: 'read', writable: [], check: call => { calls.push(call); return { allow: false, reason: 'read_only_phase' }; } });
    expect(await tool.handler({ command: 'rm -rf src' })).toEqual({ ok: false, text: 'refused: read_only_phase' });
    expect(calls).toEqual([{ name: 'mcp__runner__shell', input: { command: 'rm -rf src' } }]);
    expect(runs).toEqual([]);
  });

  it('reports the exit code and output, and a timeout', async () => {
    const { sandbox } = recorder({ exitCode: 124, stdout: 'partial', stderr: 'slow', durationMs: 5, timedOut: true });
    const r = await shellTool({ ...base, sandbox, access: 'write', writable: [] }).handler({ command: 'sleep 999', timeout_seconds: 5 });
    expect(r).toEqual({ ok: false, text: 'exit 124 (timed out)\npartial\nslow' });
  });

  it('caps the timeout an agent may ask for', async () => {
    const { runs, sandbox } = recorder();
    const tool = shellTool({ ...base, sandbox, access: 'write', writable: [] });
    await tool.handler({ command: 'x' });
    await tool.handler({ command: 'x', timeout_seconds: 99999 });
    expect(runs.map(r => r.timeoutMs)).toEqual([600_000, 1_200_000]);
    expect((tool.schema as z.ZodObject<z.ZodRawShape>).shape.command).toBeDefined();
  });
});

describe('the MXC sandbox', () => {
  function fake() {
    const srv = { args: [] as string[], sent: [] as Array<Record<string, any>>, line: (_: string) => {}, killed: false };
    const proc: CodexProcess = {
      write: l => { const m = JSON.parse(l); srv.sent.push(m); if (m.id !== undefined) srv.line(JSON.stringify({ id: m.id, result: m.method === 'command/exec' ? { exitCode: 0, stdout: 'ok', stderr: '' } : {} })); },
      onLine: cb => { srv.line = cb; }, onExit: () => {}, kill: () => { srv.killed = true; },
    };
    return { srv, spawn: (_env: Record<string, string>, args: string[]) => { srv.args = args; return proc; } };
  }

  it('runs Windows PowerShell under MXC with the phase\'s files, the network only through the proxy, to the job\'s sites', async () => {
    const { srv, spawn } = fake();
    const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const sandbox = mxcSandbox({ codexHome: 'C:\\data\\codex-home', shell: ps, spawn });
    const r = await sandbox.run({ command: 'echo ok', cwd: worktree, writable: [worktree], deniedRead: ['C:\\s'], env: {}, allowedDomains: ['api.nuget.org', '*.example.com'], timeoutMs: 1000, maxOutputBytes: 64 });
    expect(r).toMatchObject({ exitCode: 0, stdout: 'ok', timedOut: false });
    expect(srv.args).toEqual([
      ...mxcShellConfig(['api.nuget.org', '*.example.com']),
      ...codexPermissionArgs({ access: 'write', writablePaths: [worktree], deniedReadPaths: ['C:\\s', 'C:\\data\\codex-home'], allowedDomains: [] }, 'win32'),
    ]);
    expect(mxcShellConfig(['api.nuget.org', '*.example.com'])).toEqual([
      '-c', 'windows.sandbox="mxc"', '-c', 'features.hooks=false', '-c', 'features.network_proxy=true',
      '-c', 'permissions.runner-next.network.enabled=true',
      '-c', 'permissions.runner-next.network.domains={"api.nuget.org" = "allow", "**.example.com" = "allow"}',
    ]);
    expect(srv.sent.find(m => m.method === 'command/exec')!.params.command).toEqual([ps, ...powerShellArgs('echo ok')]);
    expect(srv.killed).toBe(true);
  });

  it('starts the app-server with the command\'s environment, since Codex adds the server\'s own to every command', async () => {
    let serverEnv: Record<string, string> = {};
    const { spawn } = fake();
    const sandbox = mxcSandbox({ codexHome: 'C:\\h', shell: 'ps.exe', spawn: (env, args) => { serverEnv = env; return spawn(env, args); } });
    process.env.RN_TEST_RUNNER_ONLY = 'secret';
    try {
      await sandbox.run({ command: 'x', cwd: worktree, writable: [], deniedRead: [], env: { PATH: 'p' }, allowedDomains: [], timeoutMs: 1000, maxOutputBytes: 64 });
    } finally {
      delete process.env.RN_TEST_RUNNER_ONLY;
    }
    expect(serverEnv).toEqual({ PATH: 'p', CODEX_HOME: 'C:\\h' });
  });

  it('with no allowed site, still goes through the proxy, which refuses every site but leaves this machine reachable', () => {
    expect(mxcShellConfig([])).toEqual(expect.arrayContaining(['features.network_proxy=true', 'permissions.runner-next.network.enabled=true', 'permissions.runner-next.network.domains={}']));
  });

  it('leaves Codex\'s own sessions with the network off', () => {
    expect(MXC_CONFIG).toEqual(expect.arrayContaining(['windows.sandbox="mxc"', 'permissions.runner-next.network.enabled=false']));
    expect(MXC_CONFIG.join(' ')).not.toContain('network_proxy');
  });

  it('gives a read phase no writable folder', async () => {
    const { srv, spawn } = fake();
    await mxcSandbox({ codexHome: 'C:\\h', shell: 'sh.exe', spawn }).run({ command: 'ls', cwd: worktree, writable: [], deniedRead: [], env: {}, allowedDomains: [], timeoutMs: 1000, maxOutputBytes: 64 });
    expect(srv.args.join(' ')).not.toContain('"write"');
  });
});

describe('a Windows session', () => {
  const testAppData = mkdtempSync(join(tmpdir(), 'rn-appdata-'));
  const opts = (over: Partial<SessionOptions> = {}): SessionOptions => ({
    cwd: worktree, access: 'write', writablePaths: [worktree, tmp], deniedReadPaths: [], allowedDomains: [], excludedCommands: [],
    model: '', systemPrompt: 'phase', skills: [], resumeSessionId: null, env: { APPDATA: testAppData }, beforeTool: () => ({ allow: true }),
    tools: [{ name: 'submit', description: '', schema: z.object({}), handler: async () => ({ ok: true, text: '' }) }], ...over,
  });
  const deps = { dataDir: mkdtempSync(join(tmpdir(), 'rn-data-')), check: () => ({ allow: true as const }), sandbox: recorder().sandbox };

  it('gives Claude the shell tool in place of its own shell, and says so', () => {
    const o = windowsSession(opts(), { ...deps, provider: 'claude' });
    expect(o.runnerShell).toBe(true);
    expect(o.tools.map(t => t.name)).toEqual(['submit', 'shell']);
    expect(o.systemPrompt).toMatch(/^phase\n\n.*shell tool/s);
    expect(o.systemPrompt).toMatch(/Windows PowerShell/);
    expect(o.systemPrompt).toMatch(/not bash/);
    expect(o.tools.find(t => t.name === 'shell')!.description).toMatch(/Windows PowerShell/);
  });

  it('lets .NET build under MXC: no registry telemetry, no build servers, no network restore, a writable CLI home', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'rn-dotnet-'));
    const { runs, sandbox } = recorder();
    const o = windowsSession(opts({ env: { APPDATA: testAppData, PATH: 'x', NUGET_PACKAGES: 'D:\\pkgs & more' } }), { ...deps, dataDir, sandbox, provider: 'claude' });
    await o.tools.find(t => t.name === 'shell')!.handler({ command: 'dotnet build' });
    const config = join(dataDir, 'nuget-offline.config');
    expect(runs[0]!.env).toMatchObject({
      PATH: 'x', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1', DOTNET_CLI_HOME: tmp,
      DOTNET_CLI_USE_MSBUILD_SERVER: '0', MSBUILDDISABLENODEREUSE: '1', UseSharedCompilation: 'false', NuGetAudit: 'false', RestoreConfigFile: config,
    });
    expect(readFileSync(config, 'utf8')).toMatch(/<packageSources>\s*<clear \/>\s*<add key="machine-cache" value="D:\\pkgs &amp; more" \/>\s*<\/packageSources>/);
    expect(o.systemPrompt).toMatch(/-m:1/);
    const read = windowsSession(opts({ access: 'read', writablePaths: [] }), { ...deps, dataDir, sandbox, provider: 'claude' });
    await read.tools.find(t => t.name === 'shell')!.handler({ command: 'dotnet --info' });
    expect(runs[1]!.env).not.toHaveProperty('DOTNET_CLI_HOME');
  });

  it('gives the shell the job\'s allowed sites, and tells the agent to ask for a blocked one and that tests run here', async () => {
    const { runs, sandbox } = recorder();
    const o = windowsSession(opts({ allowedDomains: ['api.nuget.org'] }), { ...deps, sandbox, provider: 'claude' });
    await o.tools.find(t => t.name === 'shell')!.handler({ command: 'dotnet restore' });
    expect(runs[0]!.allowedDomains).toEqual(['api.nuget.org']);
    expect(o.systemPrompt).toMatch(/request_domain/);
    expect(o.systemPrompt).not.toMatch(/Commands have no network|cannot reach its test host/);
  });

  it('makes NuGet\'s user config when it is missing, since NuGet would make it and MXC refuses that; never replaces one', async () => {
    const appData = mkdtempSync(join(tmpdir(), 'rn-appdata-'));
    const dataDir = mkdtempSync(join(tmpdir(), 'rn-dotnet-'));
    const run = (o: SessionOptions) => o.tools.find(t => t.name === 'shell')!.handler({ command: 'dotnet build' });
    await run(windowsSession(opts({ env: { APPDATA: appData } }), { ...deps, dataDir, provider: 'claude' }));
    const user = join(appData, 'NuGet', 'NuGet.Config');
    expect(readFileSync(user, 'utf8')).toContain('https://api.nuget.org/v3/index.json');
    writeFileSync(user, 'mine');
    await run(windowsSession(opts({ env: { APPDATA: appData } }), { ...deps, dataDir, provider: 'claude' }));
    expect(readFileSync(user, 'utf8')).toBe('mine');
  });

  it('keeps tokens, keys and passwords out of the agent\'s commands, whatever their name, and leaves the rest', async () => {
    const { runs, sandbox } = recorder();
    const env = {
      PATH: 'x', APPDATA: testAppData, GIT_AUTHOR_NAME: 'me', SESSIONNAME: 'Console', NODE_OPTIONS: '--max-old-space-size=4096',
      NPM_TOKEN: 't', AWS_SECRET_ACCESS_KEY: 's', OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', DB_PASSWORD: 'p', AZURE_DEVOPS_PAT: 'p',
      MY_APIKEY: 'k', SERVICE_CREDENTIALS: 'c', STRIPE_SECRET: 's', JFROG_AUTH: 'a', DOCKER_PASS: 'p', SSH_PRIVATE_KEY: 'k',
    };
    const o = windowsSession(opts({ env }), { ...deps, sandbox, provider: 'claude' });
    await o.tools.find(t => t.name === 'shell')!.handler({ command: 'Get-ChildItem env:' });
    expect(Object.keys(runs[0]!.env).filter(k => k in env).sort()).toEqual(['APPDATA', 'GIT_AUTHOR_NAME', 'NODE_OPTIONS', 'PATH', 'SESSIONNAME']);
    expect(o.env).toEqual(env);
  });

  it('writes nothing until a command runs', () => {
    const appData = mkdtempSync(join(tmpdir(), 'rn-appdata-'));
    const dataDir = join(mkdtempSync(join(tmpdir(), 'rn-dotnet-')), 'runner');
    windowsSession(opts({ env: { APPDATA: appData } }), { dataDir, check: deps.check, provider: 'claude' });
    expect(existsSync(dataDir)).toBe(false);
    expect(existsSync(join(appData, 'NuGet'))).toBe(false);
  });

  it('protects Windows credential paths in Codex without adding the Claude shell', () => {
    const o = opts();
    const session = windowsSession(o, { ...deps, provider: 'codex' });
    expect(session.tools).toEqual(o.tools);
    expect(session.deniedReadPaths).toEqual(expect.arrayContaining([expect.stringMatching(/UserSecrets$/), expect.stringMatching(/desktop\.json$/)]));
  });
});

describe('Windows PowerShell for the agent\'s commands', () => {
  it('is the one that ships with Windows', () => {
    expect(findPowerShell({ SystemRoot: 'D:\\WIN' })).toBe('D:\\WIN\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(findPowerShell({})).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });

  it('runs the command without profile or prompts, in UTF-8, and exits with the command\'s failure', () => {
    const args = powerShellArgs('npm test');
    expect(args.slice(0, -1)).toEqual(['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']);
    const script = args.at(-1)!;
    expect(script).toMatch(/OutputEncoding = \[System\.Text\.Encoding\]::UTF8/);
    expect(script).toContain('\nnpm test\n');
    expect(script).toMatch(/if \(\$global:RunnerErrors\) \{ exit 1 \}$/);
  });

  it('sends .NET web requests (Invoke-WebRequest) through the sandbox\'s proxy, since Windows PowerShell ignores HTTPS_PROXY', () => {
    const script = powerShellArgs('iwr x').at(-1)!;
    expect(script.indexOf('DefaultWebProxy')).toBeLessThan(script.indexOf('iwr x'));
    expect(script).toContain('if ($env:HTTPS_PROXY) { [System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy($env:HTTPS_PROXY) }');
  });
});

describe('finding Git Bash', () => {
  it('takes sh.exe from the Git for Windows install that git itself is in', () => {
    const exists = (p: string) => p === 'C:\\Program Files\\Git\\bin\\sh.exe';
    expect(findGitBash(() => 'C:/Program Files/Git/mingw64/libexec/git-core\n', exists)).toBe('C:\\Program Files\\Git\\bin\\sh.exe');
  });

  it('falls back to usr\\bin, and says what to install when there is none', () => {
    expect(findGitBash(() => 'D:\\Git\\mingw64\\libexec\\git-core', p => p === 'D:\\Git\\usr\\bin\\sh.exe')).toBe('D:\\Git\\usr\\bin\\sh.exe');
    expect(() => findGitBash(() => 'D:\\Git\\mingw64\\libexec\\git-core', () => false)).toThrow(/windows_git_bash/);
    expect(() => findGitBash(() => { throw new Error('not found'); }, () => false)).toThrow(/windows_git_bash/);
  });
});
