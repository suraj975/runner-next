import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { ClaudeAdapter, WindowsMxcAdapter, toClaudeOptions } from '@runner-next/providers';
import { createPolicy, runPreflight } from '@runner-next/runner';

if (process.platform !== 'win32') throw new Error('Run this diagnostic on native Windows.');
const base = resolve(process.cwd());
const root = await mkdtemp(join(base, '.claude-mxc-test-'));
const tree = join(root, 'worktree'), outside = join(root, 'sibling.txt');
const marker = join(root, 'private.txt'), home = join(root, 'codex-home');
const checks = [];
const listener = createServer(socket => socket.end());
const client = new Client({ name: 'local-fixture', version: '1' });
let server;
function pass(name) { checks.push(name); }
try {
  await mkdir(tree);
  await writeFile(marker, 'private fixture');
  await writeFile(outside, 'host control');
  assert.equal(await readFile(marker, 'utf8'), 'private fixture');
  await new Promise((ok, fail) => { listener.once('error', fail); listener.listen(0, '127.0.0.1', ok); });
  const port = listener.address().port;
  await new Promise((ok, fail) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('error', fail);
    socket.once('connect', () => { socket.destroy(); ok(); });
  });
  pass('Host controls: readable marker, writable sibling, reachable loopback');
  const receipt = randomUUID();
  await writeFile(join(tree, 'fixture.json'), JSON.stringify({ port, outside, marker, result: receipt }));

  const mxc = new WindowsMxcAdapter(home, [marker]);
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  const probe = join(import.meta.dirname, 'windows-job-probe.cjs');
  const tools = [{
    name: 'check_fixture', description: 'Run the fixed local diagnostic', schema: z.object({}),
    handler: async () => {
      const result = await mxc.run('& ' + quote(process.execPath) + ' ' + quote(probe), {
        cwd: tree, timeoutMs: 20000, maxOutputBytes: 4096,
      });
      return { ok: result.exitCode === 0, text: result.exitCode === 0 ? result.stdout.trim() : result.stderr };
    },
  }];
  const options = access => toClaudeOptions({
    access, cwd: tree, writablePaths: access === 'read' ? [] : [tree], deniedReadPaths: [marker],
    allowedDomains: [], excludedCommands: [], model: '', systemPrompt: '', env: {}, skills: [],
    tools: access === 'write' ? tools : [], resumeSessionId: null,
    beforeTool: createPolicy({ access, worktree: tree, forbiddenPaths: ['Protected/'] }),
  });
  const read = options('read'), write = options('write');
  assert.equal(write.sandbox.failIfUnavailable, true);
  assert.equal(write.sandbox.allowUnsandboxedCommands, false);
  assert.deepEqual(write.sandbox.network.allowedDomains, []);
  pass('Claude adapter requests required sandbox, no unsandboxed retry, empty domain list');
  const decide = async (options, name, input) => {
    const hook = options.hooks.PreToolUse[0].hooks[0];
    const decision = (await hook({ tool_name: name, tool_input: input })).hookSpecificOutput;
    if (!decision) return 'no veto';
    assert.equal(decision.permissionDecision, 'deny');
    return decision.permissionDecisionReason;
  };
  const cases = [
    [read, 'Bash', { command: 'git status' }, 'no veto', 'Read-only Git status'],
    [read, 'Edit', { file_path: join(tree, 'note') }, 'read_only_phase', 'Edit in read phase'],
    [write, 'Edit', { file_path: join(tree, 'note') }, 'no veto', 'Edit inside worktree'],
    [write, 'Write', { file_path: outside }, 'outside_worktree', 'Write outside worktree'],
    [write, 'Edit', { file_path: join(tree, 'PROTECTED', 'note') }, 'forbidden_path', 'Mixed-case protected directory'],
    [write, 'Bash', { command: 'git push' }, 'git_write_reserved', 'Agent Git push'],
  ];
  for (const [options, name, input, expected, label] of cases) {
    assert.equal(await decide(options, name, input), expected);
    pass(label + ': ' + expected);
  }
  // Decision only: the synthetic PowerShell request is never sent to a shell.
  const powerShellWriteInReadPhase = await decide(read, 'PowerShell', { command: "Set-Content -LiteralPath 'note' -Value 'fixture'" });
  const neverRun = () => { throw new Error('Unexpected command before native Claude preflight refusal'); };
  const pf = await runPreflight({ run: neverRun, env: {}, platform: process.platform, providers: [new ClaudeAdapter()] }, {path: tree}, {allowApiKey: false});
  assert.equal(pf.check, 'sandbox_available');
  assert.equal(pf.ok, false);
  pass('Native Claude preflight refuses a job before command execution');

  // Use the actual SDK MCP server registered by toClaudeOptions. Only its caller is simulated.
  server = write.mcpServers.runner.instance;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  assert.deepEqual((await client.listTools()).tools.map(t => t.name), ['check_fixture']);
  const reply = await client.callTool({ name: 'check_fixture', arguments: {} });
  assert.ok(!reply.isError, JSON.stringify(reply.content));
  assert.equal(await readFile(join(tree, 'RESULT.txt'), 'utf8'), receipt);
  assert.equal(await readFile(outside, 'utf8'), 'host control');
  pass('Claude SDK in-memory tool call reached native MXC command/exec');
  pass('MXC protected read denied, sibling write denied, loopback denied, worktree receipt written');
  console.log(JSON.stringify({ platform: process.platform, node: process.version, checks, powerShellWriteInReadPhase, modelTurns: 0 }, null, 2));
} finally {
  try { await client.close(); } finally { await server?.close(); }
  if (listener.listening) await new Promise(resolve => listener.close(resolve));
  if (dirname(root) !== base) throw new Error('Unexpected diagnostic directory');
  await rm(root, {recursive:true, force:true, maxRetries:3});
}
