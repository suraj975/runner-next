import type { SessionOptions, ToolDecision } from '@runner-next/providers';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { findPowerShell } from './powershell.js';
import { windowsDeniedPaths } from './path-guard.js';
import { ensureCodexHome, mxcSandbox, type WindowsSandbox } from './sandbox.js';
import { shellTool } from './shell-tool.js';

const SHELL_NOTE = 'On this machine commands run through the shell tool, in Windows PowerShell 5.1. There is no Bash or PowerShell tool. '
  + 'Write PowerShell, not bash: chain commands with `;` (there is no `&&`), read variables as `$env:NAME`, and use Get-ChildItem, Select-String and Get-Content; '
  + 'git, node, npm and npx work as usual. '
  + 'Commands reach only the sites allowed for this job, through a proxy; any other site is refused (403 or "CONNECT tunnel failed"). '
  + 'When one you need is refused, call `request_domain` with its host. Programs on this machine (localhost) can be reached, so tests and dev servers run. '
  + 'For .NET, pass -m:1 to dotnet build and dotnet test (worker nodes cannot connect here); restore uses only packages already on this machine.';

/**
 * What .NET needs under MXC. Its telemetry reads the registry, which MXC refuses, and crashes the CLI; the MSBuild
 * server and the compiler server talk over named pipes, which MXC blocks, and the build then fails with no error;
 * restore reads the user's NuGet.Config, which MXC refuses, and there is no network, so restore reads a config whose
 * one source is the machine's package cache (with no source at all, NuGet resolves nothing, even from the cache).
 * NuGet still opens the user's NuGet.Config, and makes it, with its usual content, when it is missing: MXC refuses
 * that, so the runner makes it first, as NuGet would on the host. The CLI home must be writable, so it is the job's
 * temporary folder.
 */
function dotnetEnv(offlineConfig: string, writableTemp: string | undefined): Record<string, string> {
  return {
    DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
    DOTNET_CLI_USE_MSBUILD_SERVER: '0', MSBUILDDISABLENODEREUSE: '1', UseSharedCompilation: 'false',
    NuGetAudit: 'false', RestoreConfigFile: offlineConfig,
    ...(writableTemp ? { DOTNET_CLI_HOME: writableTemp } : {}),
  };
}

/**
 * A name that says it holds a secret: a word of it (split at `_`) such as TOKEN, SECRET, PASSWORD, KEY after API or
 * PRIVATE, or PAT. The runner strips a fixed list on every platform; on Windows the agent's commands also lose any
 * variable named like a credential, since a token in the operator's environment (NPM_TOKEN, a cloud key) could be
 * written into the change or sent to an allowed site.
 */
const SECRET_WORD = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|APIKEY|PAT|AUTH|CREDENTIALS?|(API|ACCESS|PRIVATE|SECRET|SIGNING)_KEY)(_|$)/i;

export function withoutSecrets(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_WORD.test(k)));
}

function writeNuGetConfigs(a: { offlineConfig: string; packages: string; appData: string }): void {
  const userConfig = join(a.appData, 'NuGet', 'NuGet.Config');
  if (!existsSync(userConfig)) {
    mkdirSync(dirname(userConfig), { recursive: true });
    writeFileSync(userConfig, '<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <packageSources>\n    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" protocolVersion="3" />\n  </packageSources>\n</configuration>\n', { flag: 'wx' });
  }
  mkdirSync(dirname(a.offlineConfig), { recursive: true });
  const source = a.packages.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  writeFileSync(a.offlineConfig, `<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <packageSources>\n    <clear />\n    <add key="machine-cache" value="${source}" />\n  </packageSources>\n</configuration>\n`);
}

/**
 * Claude's own shell has no sandbox on Windows, so a Claude session gets the runner's shell tool instead. Codex runs
 * its commands under MXC itself (its adapter is given `MXC_CONFIG`), so it needs only the path and environment restrictions.
 * Files the commands need are made at the first command.
 */
export function windowsSession(opts: SessionOptions, a: {
  provider: string; dataDir: string; check: (call: { name: string; input: unknown }) => ToolDecision; sandbox?: WindowsSandbox;
}): SessionOptions {
  const deniedRead = [...new Set([...opts.deniedReadPaths, ...windowsDeniedPaths(homedir(), a.dataDir)])];
  if (a.provider === 'codex') return { ...opts, deniedReadPaths: deniedRead, env: withoutSecrets(opts.env) };
  if (a.provider !== 'claude') return opts;
  const offlineConfig = join(a.dataDir, 'nuget-offline.config');
  let ready: WindowsSandbox | null = null;
  const sandbox: WindowsSandbox = {
    run(r) {
      if (!ready) {
        writeNuGetConfigs({
          offlineConfig, packages: opts.env.NUGET_PACKAGES ?? join(homedir(), '.nuget', 'packages'),
          appData: opts.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'),
        });
        ready = a.sandbox ?? mxcSandbox({ codexHome: ensureCodexHome(a.dataDir), shell: findPowerShell(process.env) });
      }
      return ready.run(r);
    },
  };
  const tool = shellTool({
    sandbox, check: a.check, access: opts.access, cwd: opts.cwd, writable: opts.writablePaths, allowedDomains: opts.allowedDomains,
    env: { ...withoutSecrets(opts.env), ...dotnetEnv(offlineConfig, opts.writablePaths.find(p => p !== opts.cwd)) },
    deniedRead,
  });
  return { ...opts, runnerShell: true, tools: [...opts.tools, tool], systemPrompt: `${opts.systemPrompt}\n\n${SHELL_NOTE}` };
}
