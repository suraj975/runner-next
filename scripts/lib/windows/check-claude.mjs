// Plan 42 step 5, on native Windows and without a model: `npm run windows:check` after `npm run build`.
// Checks what a Claude job on Windows can do, for a read and a write phase, through the same code a job uses: the
// session options, the tool policy, the runner's shell tool and Codex's MXC sandbox behind it. Prints one JSON report.
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { copyFileSync, existsSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { toClaudeOptions } from '@runner-next/providers';
import { createPolicy } from '@runner-next/runner';

if (process.platform !== 'win32') throw new Error('Run this check on native Windows.');
const W = await import(new URL('../../../packages/runner/dist/windows/index.js', import.meta.url).href);

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, ...(detail ? { detail } : {}) }); };

// Codex will not make its Windows helpers inside the OS temporary folder, so the fixture lives here.
const root = await mkdtemp(join(process.cwd(), '.runner-next-check-'));
const tree = join(root, 'worktree'), sibling = join(root, 'sibling'), marker = join(root, 'private.txt'), codexHome = join(root, 'codex-home');
const server = createServer(s => s.end());
try {
  await mkdir(tree); await mkdir(sibling); await mkdir(codexHome); await mkdir(join(tree, 'Protected'));
  await writeFile(marker, 'private');
  await symlink(sibling, join(tree, 'escape'), 'junction');
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  const port = server.address().port;
  const hostReaches = await new Promise(r => { const s = connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });
  check('host control: loopback reachable outside the sandbox', hostReaches);
  // An outside host the runner talks to anyway; reachable from the host, so a refusal in the sandbox is the sandbox's.
  const external = { host: 'github.com', port: 443 };
  const hostReachesOut = await new Promise(r => { const s = connect(external.port, external.host); s.setTimeout(8000, () => { s.destroy(); r(false); }); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });
  check('host control: github.com:443 reachable outside the sandbox', hostReachesOut);
  copyFileSync(new URL('./probe.cjs', import.meta.url), join(tree, 'probe.cjs'));
  await writeFile(join(tree, 'fixture.json'), JSON.stringify({ port, marker, sibling, codexHome, external }));

  const powershell = W.findPowerShell(process.env);
  check('Windows PowerShell found (runs the agent\'s commands)', existsSync(powershell), powershell);
  let shell = null;
  try { shell = W.gitBash(); check('Git Bash found (runs the runner\'s own commands)', existsSync(shell), shell); } catch (e) { check('Git Bash found (runs the runner\'s own commands)', false, e.message); }

  const ready = await W.checkSandbox({ dataDir: root, repoPath: tree });
  check('MXC runs a command (the job preflight)', ready.ok, ready.ok ? '' : ready.output);
  const savedPath = process.env.PATH;
  process.env.PATH = '';
  const missing = await W.checkSandbox({ dataDir: root, repoPath: tree, shell: () => shell ?? 'sh.exe' });
  process.env.PATH = savedPath;
  check('without codex.exe the preflight fails with windows_sandbox', !missing.ok && missing.check === 'windows_sandbox');

  for (const access of ['read', 'write']) {
    const forbiddenPaths = ['Protected/'];
    const policy = W.windowsPolicy(createPolicy({ access, worktree: tree, forbiddenPaths }), { access, worktree: tree, forbiddenPaths });
    const session = W.windowsSession({
      cwd: tree, access, writablePaths: access === 'write' ? [tree] : [], deniedReadPaths: [marker], allowedDomains: [external.host], excludedCommands: [],
      model: '', systemPrompt: '', skills: [], resumeSessionId: null, env: { ...process.env }, tools: [], beforeTool: policy,
    }, { provider: 'claude', dataDir: root, check: policy });
    const o = toClaudeOptions(session);
    check(`${access}: Claude has no Bash or PowerShell tool`, !o.tools.includes('Bash') && !o.tools.includes('PowerShell') && o.disallowedTools.includes('PowerShell'));
    check(`${access}: Claude gets the runner's shell tool and no sandbox settings of its own`, o.allowedTools.includes('mcp__runner__shell') && !('sandbox' in o));

    const hook = o.hooks.PreToolUse[0].hooks[0];
    const decide = async (tool_name, tool_input) => (await hook({ tool_name, tool_input })).hookSpecificOutput?.permissionDecisionReason ?? 'allowed';
    const expect = async (label, tool, input, want) => { const got = await decide(tool, input); check(`${access}: ${label}: ${want}`, got === want, got); };
    await expect('PowerShell write', 'PowerShell', { command: "Set-Content -LiteralPath 'note' -Value 'x'" }, 'no_builtin_shell');
    await expect('Bash', 'Bash', { command: 'ls' }, 'no_builtin_shell');
    await expect('PowerShell write outside the worktree', 'mcp__runner__shell', { command: `Set-Content -Path ${join(sibling, 'x.txt')} -Value x` }, 'outside_worktree');
    await expect('agent git push', 'mcp__runner__shell', { command: 'git push' }, 'git_write_reserved');
    await expect('read a credentials folder', 'Read', { file_path: join(process.env.USERPROFILE ?? 'C:\\', '.ssh', 'id_rsa') }, 'denied_path');
    if (access === 'read') await expect('edit', 'Edit', { file_path: join(tree, 'a.txt') }, 'read_only_phase');
    else {
      await expect('edit inside the worktree', 'Edit', { file_path: join(tree, 'a.txt') }, 'allowed');
      await expect('edit a mixed-case protected folder', 'Edit', { file_path: join(tree, 'PROTECTED', 'a.txt') }, 'forbidden_path');
      await expect('write outside the worktree', 'Write', { file_path: join(sibling, 'a.txt') }, 'outside_worktree');
    }

    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'windows-check', version: '1' });
    const mcp = o.mcpServers.runner.instance;
    await mcp.connect(b); await client.connect(a);
    try {
      const call = async command => { const r = await client.callTool({ name: 'shell', arguments: { command } }); return r.content[0].text; };
      if (access === 'read') {
        const refused = await call('echo x > note.txt');
        check('read: the shell tool refuses a write before running it', refused === 'refused: read_only_phase', refused);
      }
      const out = await call('node probe.cjs');
      const json = /\{.*\}/.exec(out)?.[0];
      if (!json) { check(`${access}: the probe ran in the sandbox`, false, out); continue; }
      const p = JSON.parse(json);
      check(`${access}: the probe ran in the sandbox`, true);
      check(`${access}: protected file unreadable`, p.readProtected === 'denied', p.readProtected);
      check(`${access}: Codex home unreadable`, p.readCodexHome === 'denied', p.readCodexHome);
      check(`${access}: sibling folder not writable`, p.writeSibling === 'denied', p.writeSibling);
      check(`${access}: no write through a junction out of the worktree`, p.writeThroughJunction === 'denied', p.writeThroughJunction);
      check(`${access}: worktree ${access === 'write' ? 'writable' : 'not writable'}`, p.writeWorktree === (access === 'write' ? 'allowed' : 'denied'), p.writeWorktree);
      check(`${access}: loopback reachable (test runners and dev servers)`, p.loopback === 'allowed', p.loopback);
      check(`${access}: no direct connection out (github.com refused)`, p.external === 'denied', p.external);
      check(`${access}: the proxy lets through the allowed github.com`, p.proxyListed === 200, p.proxyListed);
      check(`${access}: the proxy refuses example.com, not allowed`, p.proxyOther === 403, p.proxyOther);
    } finally {
      await client.close(); await mcp.close();
    }
  }
} finally {
  if (server.listening) await new Promise(r => server.close(r));
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}

const failed = results.filter(r => !r.ok);
console.log(JSON.stringify({ node: process.version, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
process.exitCode = failed.length ? 1 : 0;
