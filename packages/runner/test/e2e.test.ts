import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { start, createToken, type RunningServer } from '@runner-next/control-plane';
import { FakeAdapter, type FakeScript, type FakeStep, type SessionOptions } from '@runner-next/providers';
import { ControlPlaneClient } from '../src/client.js';
import { runLoop, type RunnerDeps } from '../src/loop.js';
import { run } from '../src/exec.js';
import { LocalCodeHost } from '../src/push.js';
import type { RunnerConfig } from '../src/config.js';
import { sh, tempRepo, tempDir } from './gitutil.js';
import { loadSkills, BUNDLED_SKILLS_DIR } from '../src/skills.js';
import { GitHubCodeHost } from '../src/code-hosts.js';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { PassThrough } from 'node:stream';
import { attach } from '../src/attach-cli.js';
import { createServer } from 'node:http';
import { portInUse } from '../src/preview.js';
import { FileSecretStore } from '../src/secrets.js';
import { win } from '../src/windows/load.js';

const testShell = () => win()?.gitBash() ?? '/bin/sh';
const shellEnv = () => ({ PATH: win() ? process.env.PATH! : '/usr/bin:/bin', PS1: '$ ' });

type Json = Record<string, any>;

const plan = { summary: 'Add b.txt', steps: [{ title: 'Create src/b.txt', detail: '', files: ['src/b.txt'] }], risks: [], readiness: 'ready' };
const report = { steps: [{ title: 'Create src/b.txt', status: 'done', note: '' }], deviations: [], tests: { added: ['src/a.test.ts'], ran: ['npm test'] } };
const approve = { tool: 'submit_review', input: { verdict: 'approve', findings: [] } } satisfies FakeStep;

const phaseOf = (o: SessionOptions) => o.systemPrompt.match(/Current phase: (\w+)/)?.[1] ?? (o.systemPrompt.includes('discussing') ? 'discussion' : '?');

/** The happy-path script, by phase; tests override phases. */
function script(over: Partial<Record<string, FakeScript>> = {}): FakeScript {
  return (o, received) => {
    const phase = received.at(-1)?.startsWith('The operator says') ? 'discussion' : phaseOf(o);
    if (over[phase]) return over[phase]!(o, received);
    if (phase === 'analysis') return [{ say: 'looking' }, { tool: 'submit_plan', input: plan }, { endTurn: { usd: 0.5 } }];
    if (phase === 'implementation') return [{ write: { path: 'src/b.txt', content: 'b\n' } }, { tool: 'submit_implementation_report', input: report }, { endTurn: { usd: 1 } }];
    if (phase === 'review') return [approve, { endTurn: { usd: 0.25 } }];
    return [{ say: 'ok' }];
  };
}

interface Env {
  server: RunningServer;
  repo: string;
  op: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: Json }>;
  runner(adapter: FakeAdapter, opts?: { dataDir?: string; client?: ControlPlaneClient; host?: RunnerDeps['host']; terminal?: RunnerDeps['terminal']; appBrowser?: RunnerDeps['appBrowser']; more?: FakeAdapter[]; prCheckEveryMs?: number; stallMinutes?: number; portClashWaitMs?: number; log?: (line: string) => void }): { stop(): Promise<void>; dataDir: string; deps: RunnerDeps };
  /** The control plane's data folder, where its database is. */
  cpDataDir: string;
  userToken: string;
  advance(ms: number): void;
  runnerToken: string;
}

let env: Env | undefined;
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
  await env?.server.close();
  env = undefined;
});

async function boot(verify = 'test -f src/b.txt', preflight: Array<{ name: string; command: string }> = [], codeHost: Record<string, unknown> = { type: 'local' }): Promise<Env> {
  const dataDir = tempDir('rn-cp-');
  const configPath = join(dataDir, 'runner-next.config.json');
  writeFileSync(configPath, JSON.stringify({ dataDir, port: 0 }));
  let offset = 0;
  const clock = () => new Date(Date.now() + offset).toISOString();
  const userToken = createToken(configPath, 'user', 'alice', 'e2e');
  const runnerToken = createToken(configPath, 'runner', 'runner-1', 'e2e');
  const server = await start(configPath, { clock });
  const op = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(server.url + path, {
      method, headers: { authorization: `Bearer ${userToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : {} };
  };
  const repo = tempRepo();
  await op('POST', '/repos', { id: 'repo-1', name: 'demo', profile: { path: repo, verify: [{ name: 'test', command: verify }], preflight, codeHost } });
  return {
    server, repo, op, runnerToken, userToken, cpDataDir: dataDir,
    advance: ms => { offset += ms; },
    runner(adapter, opts = {}) {
      const runnerDataDir = opts.dataDir ?? tempDir('rn-runner-');
      const cfg: RunnerConfig = { controlPlaneUrl: server.url, token: runnerToken, name: 'test', dataDir: runnerDataDir, repoIds: ['repo-1'], pollSeconds: 0.02, maxActiveJobs: 2, allowApiKey: false, providers: { claude: true, codex: false }, stallMinutes: opts.stallMinutes ?? 0 };
      const deps: RunnerDeps = {
        cfg, client: opts.client ?? new ControlPlaneClient(cfg), adapters: Object.fromEntries([adapter, ...(opts.more ?? [])].map(a => [a.name, a])), run, newId: randomUUID,
        host: opts.host ?? (() => new LocalCodeHost()), env: { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: join(runnerDataDir, 'claude') }, secrets: new FileSecretStore(runnerDataDir), ...(opts.terminal ? { terminal: opts.terminal } : {}), ...(opts.appBrowser ? { appBrowser: opts.appBrowser } : {}), ...(opts.prCheckEveryMs ? { prCheckEveryMs: opts.prCheckEveryMs } : {}), portClashWaitMs: opts.portClashWaitMs ?? 300, skills: loadSkills([BUNDLED_SKILLS_DIR]), log: opts.log ?? (process.env.RN_DEBUG ? (l: string) => console.log(`[${runnerDataDir.slice(-6)}] ${l}`) : undefined),
      };
      const ctrl = new AbortController();
      const loop = runLoop(deps, ctrl.signal);
      const stop = async () => { ctrl.abort(); await loop; };
      stops.push(stop);
      return { stop, dataDir: runnerDataDir, deps };
    },
  };
}

// Generous limits: a wait ends as soon as the job gets there, and a busy machine (the whole suite in parallel) is slow.
async function waitFor(env: Env, id: string, pred: (j: Json) => boolean, what: string, ms = 30000): Promise<Json> {
  const until = Date.now() + ms;
  let last: Json = {};
  while (Date.now() < until) {
    last = (await env.op('GET', `/jobs/${id}`)).body;
    if (pred(last)) return last;
    await new Promise(r => setTimeout(r, 15));
  }
  throw new Error(`timed out waiting for ${what}; job is ${JSON.stringify(last.job && { status: last.job.status, phase: last.job.phase, reason: last.job.reason })}`);
}

const at = (status: string, phase?: string) => (j: Json) => j.job?.status === status && (phase === undefined || j.job.phase === phase);

async function createJob(env: Env, body: Json = {}) {
  const r = await env.op('POST', '/jobs', { ticketKey: 'ABC-1', repoId: 'repo-1', templateId: 'standard', ticketText: 'Add src/b.txt', ...body });
  expect(r.status).toBe(201);
  return r.body.job.id as string;
}

async function approveGate(env: Env, id: string, gate: string) {
  const j = await waitFor(env, id, at('waiting', gate), `gate ${gate}`);
  const r = await env.op('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate, decision: 'approve', subject: j.gateSubject });
  expect(r.status).toBe(200);
}

/** After the push a job waits at the PR approval until the operator marks it complete. */
const pushed = at('waiting', 'pr_gate');

async function markComplete(env: Env, id: string): Promise<Json> {
  await approveGate(env, id, 'pr_gate');
  return waitFor(env, id, at('done'), 'done');
}

async function events(env: Env, id: string): Promise<Json[]> {
  return (await env.op('GET', `/jobs/${id}/events?limit=1000`)).body.events.map((e: Json) => e.event);
}

describe('runner end to end with the fake provider', { timeout: 120000 }, () => {
  it('runs a job on a connected maker, and stops it with the reason once its project is unticked', async () => {
    env = await boot();
    const service = createServer((_, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ type: 'message' })); });
    await new Promise<void>(r => service.listen(0, '127.0.0.1', r));
    stops.push(async () => { service.close(); });
    const connect = (repoIds: string[]) => env!.op('PUT', '/makers/custom', { baseUrl: `http://127.0.0.1:${(service.address() as { port: number }).port}`, label: 'My server', models: [{ id: 'm1', label: 'M1', images: false }], repoIds });
    expect((await connect(['repo-1'])).status).toBe(200);
    const mine = new FakeAdapter(script(), { name: 'custom' });
    const r = env.runner(new FakeAdapter(script()));
    let told = 0;
    r.deps.makerAdapter = () => { told++; return mine; };
    const id = await createJob(env, { config: { provider: 'custom', model: 'm1' } });
    const j = await waitFor(env, id, at('waiting', 'plan'), 'the plan by the maker\'s model');
    expect(mine.sessions).toHaveLength(1);
    await connect([]);
    await expect.poll(() => told, { timeout: 15000 }).toBe(2);
    await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'why b.txt?' });
    const said = async () => JSON.stringify((await env!.op('GET', `/jobs/${id}/activity`)).body);
    await expect.poll(said, { timeout: 15000 }).toContain('My server may not be used in this project');
    // A plan cannot be approved while an answer is still being recorded.
    await waitFor(env, id, x => x.job.replying === false, 'the answer to end');
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: j.gateSubject })).status).toBe(200);
    await waitFor(env, id, at('needs_input'), 'the job to stop');
    expect((await events(env, id)).filter(e => e.type === 'preflight.failed').at(-1)).toMatchObject({ check: 'provider:custom', output: expect.stringContaining('My server may not be used in this project') });
    expect(mine.sessions).toHaveLength(1);
  });

  it('a server added and turned on in the MCP servers page reaches the analysis session with its variable; a missing one fails the phase', async () => {
    env = await boot();
    const server = { transport: 'stdio', command: 'jira-mcp', args: [], env: ['JIRA_MCP_TOKEN'], phases: ['analysis'], providers: ['claude'], enabled: true };
    expect((await env.op('PUT', '/mcp-servers/jira', server)).status).toBe(200);
    const adapter = new FakeAdapter(script());
    const r = env.runner(adapter);
    r.deps.env.JIRA_MCP_TOKEN = 'tok';
    const id = await createJob(env);
    await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
    expect(adapter.sessions[0]!.opts.mcpServers).toEqual([{ name: 'jira', command: 'jira-mcp', args: [], env: { JIRA_MCP_TOKEN: 'tok' } }]);
    await r.stop();

    const second = new FakeAdapter(script());
    env.runner(second);
    const failing = await createJob(env, { ticketKey: 'ABC-2' });
    await waitFor(env, failing, at('needs_input'), 'the phase to stop');
    expect((await events(env, failing)).find(e => e.type === 'phase.failed')).toMatchObject({ phaseId: 'analysis', reason: 'mcp_env_missing' });
    expect(second.sessions).toHaveLength(0);
  });

  it('a server that needs a secret stops the phase; the secret is saved from the API, the runner stores it, and Retry passes', async () => {
    env = await boot();
    const value = 'figd_e2e-never-stored-by-the-control-plane';
    await env.op('PUT', '/mcp-servers/figma', { transport: 'stdio', command: 'figma-mcp', env: ['FIGMA_API_KEY'], phases: ['analysis'], providers: ['claude'], enabled: true });
    await env.op('PUT', '/mcp-servers/jira', { transport: 'stdio', command: 'jira-mcp', env: ['JIRA_MCP_TOKEN'], phases: ['review'], providers: ['claude'], enabled: true });
    const adapter = new FakeAdapter(script());
    const lines: string[] = [];
    const r = env.runner(adapter, { log: l => { lines.push(l); } });
    r.deps.env.JIRA_MCP_TOKEN = 'from-the-environment';
    const id = await createJob(env);
    const stopped = await waitFor(env, id, at('needs_input'), 'the phase to stop');
    expect((await events(env, id)).find(e => e.type === 'phase.failed')).toMatchObject({ reason: 'mcp_env_missing', detail: 'FIGMA_API_KEY (for figma) is not set on runner test' });
    expect(stopped.job.reasonDetail).toBe('FIGMA_API_KEY (for figma) is not set on runner test');
    expect(adapter.sessions).toHaveLength(0);

    const secrets = async (): Promise<Json[]> => (await env!.op('GET', '/runners')).body.runners[0].secrets;
    const until = async (pred: (s: Json[]) => boolean, what: string) => {
      for (const end = Date.now() + 8000; Date.now() < end; await new Promise(r => setTimeout(r, 15))) if (pred(await secrets())) return;
      throw new Error(`timed out waiting for ${what}: ${JSON.stringify(await secrets())}`);
    };
    await until(s => s.some(x => x.name === 'JIRA_MCP_TOKEN'), 'the hello to name what the environment has');
    expect(await secrets()).toEqual([expect.objectContaining({ name: 'JIRA_MCP_TOKEN', status: 'set', source: 'environment', usedBy: ['jira'] })]);

    const runnerId = (await env.op('GET', '/runners')).body.runners[0].id;
    expect((await env.op('PUT', `/runners/${runnerId}/secrets/FIGMA_API_KEY`, { value })).status).toBe(200);
    await until(s => s.some(x => x.name === 'FIGMA_API_KEY' && x.status === 'set'), 'the runner to store the secret');
    expect(await r.deps.secrets.get('FIGMA_API_KEY')).toBe(value);
    if (process.platform !== 'win32') expect(statSync(join(r.dataDir, 'secrets.json')).mode & 0o777).toBe(0o600);

    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'retry' })).status).toBe(200);
    await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
    expect(adapter.sessions[0]!.opts.mcpServers).toEqual([{ name: 'figma', command: 'figma-mcp', args: [], env: { FIGMA_API_KEY: value } }]);
    expect(adapter.sessions[0]!.opts.env).not.toHaveProperty('FIGMA_API_KEY');

    const told = JSON.stringify([await events(env, id), (await env.op('GET', `/jobs/${id}/activity?limit=1000`)).body, (await env.op('GET', '/runners')).body, (await env.op('GET', `/jobs/${id}`)).body]);
    expect(told).not.toContain(value);
    expect(lines.join('\n')).toContain('secret FIGMA_API_KEY stored');
    expect(lines.join('\n')).not.toContain(value);
    for (const f of readdirSync(env.cpDataDir).filter(f => f.startsWith('runner-next.db'))) expect(readFileSync(join(env.cpDataDir, f)).includes(value)).toBe(false);

    await env.op('DELETE', `/runners/${runnerId}/secrets/FIGMA_API_KEY`);
    await until(s => !s.some(x => x.name === 'FIGMA_API_KEY'), 'the runner to delete the secret');
    expect(await r.deps.secrets.get('FIGMA_API_KEY')).toBeNull();
  });

  it('an agent stopped by its account\'s usage limit stops the job once, with its line; Retry after the reset goes on', async () => {
    env = await boot();
    const line = "You've hit your individual spend limit · your 5-hour limit resets 4:40pm";
    let limited = true;
    const usual = script();
    const adapter = new FakeAdapter((opts, received) => limited ? [{ limit: line }] : usual(opts, received));
    env.runner(adapter);
    const id = await createJob(env);
    const stopped = await waitFor(env, id, at('needs_input'), 'the phase to stop');
    expect(stopped.job).toMatchObject({ phase: 'analysis', reason: 'usage_limit', reasonDetail: line });
    const told = await events(env, id);
    expect(told.filter(e => e.type === 'phase.started')).toHaveLength(1);
    expect(told.filter(e => e.type === 'phase.failed')).toEqual([expect.objectContaining({ reason: 'usage_limit', detail: line })]);
    expect(adapter.sessions[0]!.received).toHaveLength(1);

    limited = false;
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'retry' })).status).toBe(200);
    await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
  });

  it('a job that moves implementation to another agent starts it fresh, handed the earlier conversation', async () => {
    env = await boot();
    const claude = new FakeAdapter(script());
    const codex = new FakeAdapter(script(), { name: 'codex' });
    env.runner(claude, { more: [codex] });
    const id = await createJob(env, { config: { phaseModels: { implementation: 'codex:gpt-6.1-sol' } } });
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');

    expect(claude.sessions.map(s => phaseOf(s.opts))).toEqual(['analysis', 'review']);
    const impl = codex.sessions.find(s => phaseOf(s.opts) === 'implementation')!;
    expect(impl.opts.resumeSessionId).toBeNull();
    expect(impl.opts.model).toBe('gpt-6.1-sol');
    expect(impl.received[0]).toContain('## Earlier work by another agent');
    expect(impl.received[0]).toContain('Earlier in this job, claude worked on it');
    expect(impl.received[0]).toContain('analysis, agent] looking');
    expect(impl.opts.tools.map(t => t.name)).toContain('job_history_read');

    const bound = (await events(env, id)).filter(e => e.type === 'phase.session_bound').map(e => e.provider);
    expect(bound).toEqual(['claude', 'codex', 'claude']);
    const kinds = (await env.op('GET', `/jobs/${id}/artifacts`)).body.artifacts.map((a: Json) => a.kind);
    expect(kinds).toContain('handoff');
  });

  it('sent back to fix from the push gate: implementation gets the request and the findings, then verification, review and the push gate again', async () => {
    env = await boot();
    let impl = 0;
    const adapter = new FakeAdapter(script({
      implementation: () => [{ write: { path: 'src/b.txt', content: ++impl === 1 ? 'b\n' : 'b fixed\n' } }, { tool: 'submit_implementation_report', input: report }, { endTurn: { usd: 1 } }],
      review: () => [{ tool: 'submit_review', input: { verdict: 'approve', findings: [{ severity: 'medium', message: 'The Log tab error shows in the wrong place', file: 'src/b.txt' }] } }, { endTurn: { usd: 0.25 } }],
    }));
    env.runner(adapter);
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    const first = await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    expect(first.allowedActions).toContain('sendBackToFix');

    const sent = await env.op('POST', `/jobs/${id}/commands`, { type: 'sendBackToFix', messageId: 'm-fix', body: 'Fix the Log tab one' });
    expect(sent.status).toBe(200);
    const again = await waitFor(env, id, j => at('waiting', 'push_gate')(j) && j.job.headCommit !== first.job.headCommit, 'push gate after the fix');

    const fixPrompt = adapter.sessions.flatMap(s => s.received).find(m => m.includes('## Sent back to fix by the operator'))!;
    expect(fixPrompt).toContain('Fix the Log tab one');
    expect(fixPrompt).toContain('- medium: The Log tab error shows in the wrong place (src/b.txt)');
    expect(again.job.fixRequest).toBeNull();
    const types = (await events(env, id)).map(e => e.type);
    expect(types.filter(t => t === 'phase.succeeded').length).toBeGreaterThan(4);
    expect(types).toContain('job.sent_back');
  });

  it('comments on the change: drafts sent to Fix together, the agent answers each (a report missing one is refused), the review sees the answers', async () => {
    env = await boot();
    let impl = 0;
    let refusal = '';
    const adapter = new FakeAdapter(script({
      implementation: (o, received) => {
        impl++;
        if (impl === 1) return [{ write: { path: 'src/b.txt', content: 'b\n' } }, { tool: 'submit_implementation_report', input: report }, { endTurn: { usd: 1 } }];
        const ids = [...received.findLast(m => m.includes('### Comment'))!.matchAll(/### Comment (\S+):/g)].map(m => m[1]!);
        const tool = o.tools.find(t => t.name === 'submit_implementation_report')!;
        void tool.handler({ ...report, operatorComments: [{ id: ids[0], outcome: 'addressed', note: 'renamed' }] }).then(r => { refusal = r.text; });
        return [
          { write: { path: 'src/b.txt', content: 'b fixed\n' } },
          { tool: 'submit_implementation_report', input: { ...report, operatorComments: [
            { id: ids[0], outcome: 'addressed', note: 'renamed' }, { id: ids[1], outcome: 'not_changed', note: 'the test needs it' },
          ] } },
          { endTurn: { usd: 1 } },
        ];
      },
    }));
    env.runner(adapter);
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    const first = await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    const head = first.job.headCommit as string;

    const draft = (body: string, line: number) => env!.op('POST', `/jobs/${id}/comments`, { file: 'src/b.txt', startLine: line, endLine: line, commit: head, quote: 'b', body });
    const c1 = (await draft('Rename b', 1)).body.comment.id;
    const c2 = (await draft('Drop the newline', 1)).body.comment.id;
    const sent = await env.op('POST', `/jobs/${id}/commands`, { type: 'sendBackToFix', commentIds: [c1, c2] });
    expect(sent.status).toBe(200);
    const again = await waitFor(env, id, j => at('waiting', 'push_gate')(j) && j.job.headCommit !== head, 'push gate after the fix');

    const fixPrompt = adapter.sessions.flatMap(s => s.received).find(m => m.includes('## Sent back to fix by the operator'))!;
    expect(fixPrompt).toContain(`### Comment ${c1}: src/b.txt:1 (written on commit ${head.slice(0, 7)})`);
    expect(fixPrompt).toContain('Drop the newline');
    expect(refusal).toContain('comment_unanswered');
    expect(refusal).toContain(c2);
    const reviewPrompt = adapter.sessions.filter(s => phaseOf(s.opts) === 'review').at(-1)!.received[0]!;
    expect(reviewPrompt).toContain('## Operator comments and the answers');
    expect(reviewPrompt).toContain('Answer: not changed: the test needs it');

    const comments = (await env.op('GET', `/jobs/${id}/comments`)).body.comments;
    expect(comments.map((c: Json) => [c.id, c.status, c.answer])).toEqual([
      [c1, 'answered', { outcome: 'addressed', note: 'renamed', commit: again.job.headCommit }],
      [c2, 'answered', { outcome: 'not_changed', note: 'the test needs it', commit: null }],
    ]);
    const sentBack = (await events(env, id)).find(e => e.type === 'job.sent_back')!;
    expect(sentBack.comments.map((c: Json) => c.id)).toEqual([c1, c2]);
  });

  it('a job can run every phase on one other agent', async () => {
    env = await boot();
    const codex = new FakeAdapter(script(), { name: 'codex' });
    env.runner(codex);
    const id = await createJob(env, { config: { provider: 'codex', model: 'gpt-6.1-sol' } });
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    expect(codex.sessions.map(s => phaseOf(s.opts))).toEqual(['analysis', 'implementation', 'review']);
    expect(codex.sessions[1]!.opts.resumeSessionId).toBeTruthy();
    expect(codex.sessions.some(s => s.received.some(m => m.includes('Earlier work by another agent')))).toBe(false);
  });

  it('takes a standard job from created to done against a temp repo', async () => {
    env = await boot();
    const adapter = new FakeAdapter(script());
    const r = env.runner(adapter);
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await approveGate(env, id, 'push_gate');
    const atPrGate = await waitFor(env, id, pushed, 'pushed');
    expect(atPrGate.job).toMatchObject({ prState: 'open', prGate: true });
    expect(existsSync(join(r.dataDir, 'jobs', id, 'worktree', '.git'))).toBe(true);
    const done = await markComplete(env, id);
    expect(done.job.prUrl).toMatch(/^local:\/\/runner\/abc-1-/);
    expect(done.job.spentUsd).toBeCloseTo(1.75);
    const branch = done.job.branch;
    expect(sh(env.repo, 'show', `${branch}:src/b.txt`)).toBe('b');
    const worktree = join(r.dataDir, 'jobs', id, 'worktree');
    expect(readdirSync(worktree).sort()).toEqual(['.git', 'src']);
    expect(sh(worktree, 'status', '--porcelain')).toBe('');
    expect(readdirSync(join(worktree, 'src')).sort()).toEqual(['a.txt', 'b.txt']);
    const review = adapter.sessions.find(s => phaseOf(s.opts) === 'review')!;
    expect(review.received[0]).toContain('src/b.txt');
    expect(review.closed).toBe(true);
    const activity = (await env.op('GET', `/jobs/${id}/activity?limit=1000`)).body.items;
    expect(activity.some((a: Json) => a.kind === 'text' && a.payload.text === 'looking')).toBe(true);
  });

  it('a GitHub-hosted repo gets the approved commit pushed and a pull request opened', async () => {
    env = await boot('test -f src/b.txt', [], { type: 'github', remote: 'https://github.com/acme/demo.git' });
    const remote = tempDir('rn-remote-');
    execFileSync('git', ['clone', '-q', '--bare', env.repo, remote]);
    const prs: Json[] = [];
    const fakeGitHub = (async (url: string, init: RequestInit = {}) => {
      if (url === 'https://api.gh.test/repos/acme/demo' && (init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ full_name: 'acme/demo', permissions: { push: true } }));
      if (url === 'https://api.gh.test/repos/acme/demo/pulls' && init.method === 'POST') {
        prs.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ html_url: 'https://github.com/acme/demo/pull/1' }), { status: 201 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const host = () => new GitHubCodeHost({ target: { provider: 'github', org: 'acme', project: '', repo: 'demo' }, token: 'ghp_test', pushUrl: remote, fetchImpl: fakeGitHub, apiBase: 'https://api.gh.test' });
    env.runner(new FakeAdapter(script()), { host });
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await approveGate(env, id, 'push_gate');
    const done = await waitFor(env, id, pushed, 'pushed');
    expect(done.job.prUrl).toBe('https://github.com/acme/demo/pull/1');
    expect(execFileSync('git', ['--git-dir', remote, 'rev-parse', `refs/heads/${done.job.branch}`], { encoding: 'utf8' }).trim()).toBe(done.job.headCommit);
    expect(prs).toHaveLength(1);
    expect(prs[0]).toMatchObject({ head: done.job.branch, base: 'main', title: 'ABC-1: Add b.txt' });
    expect(prs[0]!.body).toContain('## Checks');
    expect(prs[0]!.body).toContain('## What changed\n\n- Create src/b.txt — 1 file');
    expect(prs[0]!.body).toContain('`test`: passed');
    expect(prs[0]!.body).not.toContain('Verdict');
  });

  describe('continuing a pushed job', () => {
    /** A GitHub repo backed by a bare remote, with one pull request whose state the test sets. */
    function github(env: Env, routes: (url: string, method: string, init: RequestInit) => Response | null = () => null) {
      const remote = tempDir('rn-remote-');
      execFileSync('git', ['clone', '-q', '--bare', env.repo, remote]);
      const pr = { state: 'open', merged: false, opened: [] as Json[], patched: [] as Json[] };
      const fetchImpl = (async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET';
        const routed = routes(url, method, init);
        if (routed) return routed;
        if (url === 'https://api.gh.test/repos/acme/demo' && method === 'GET') return new Response(JSON.stringify({ full_name: 'acme/demo', permissions: { push: true } }));
        if (url === 'https://api.gh.test/repos/acme/demo/pulls' && method === 'POST') {
          pr.opened.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify({ html_url: 'https://github.com/acme/demo/pull/1' }), { status: 201 });
        }
        if (url === 'https://api.gh.test/repos/acme/demo/pulls/1' && method === 'GET') return new Response(JSON.stringify({ state: pr.state, merged: pr.merged }));
        if (url === 'https://api.gh.test/repos/acme/demo/pulls/1' && method === 'PATCH') {
          pr.patched.push(JSON.parse(String(init.body)));
          return new Response('{}');
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;
      const host = () => new GitHubCodeHost({ target: { provider: 'github', org: 'acme', project: '', repo: 'demo' }, token: 'ghp_test', pushUrl: remote, fetchImpl, apiBase: 'https://api.gh.test' });
      return { remote, pr, host };
    }

    /** The github() remote, with review comments on the pull request and a record of the runner's replies. */
    function reviewed(env: Env, replyStatus = 201) {
      const replies: Array<{ url: string; body: string }> = [];
      const lineComments: Json[] = [
        { id: 11, path: 'src/b.txt', line: 1, user: { login: 'rania' }, body: 'Say saved in b.txt', created_at: '2026-01-01T00:00:00Z' },
        { id: 12, path: 'src/b.txt', line: 1, user: { login: 'omar' }, body: 'Is this cached?', created_at: '2026-01-02T00:00:00Z' },
      ];
      const gh = github(env, (url, method, init) => {
        if (url === 'https://api.gh.test/repos/acme/demo/pulls/1/comments?per_page=100') return new Response(JSON.stringify(lineComments));
        if (url === 'https://api.gh.test/repos/acme/demo/issues/1/comments?per_page=100') return new Response('[]');
        if (method === 'POST' && url.includes('/replies')) {
          replies.push({ url, body: JSON.parse(String(init.body)).body });
          return new Response('{}', { status: replyStatus });
        }
        return null;
      });
      return { ...gh, replies };
    }

    const answered = () => {
      let n = 0;
      return script({
        implementation: () => ++n === 1
          ? [{ write: { path: 'src/b.txt', content: 'b\n' } }, { tool: 'submit_implementation_report', input: report }, { endTurn: { usd: 1 } }]
          : [{ write: { path: 'src/b.txt', content: 'b saved\n' } }, { tool: 'submit_implementation_report', input: { ...report, operatorComments: [{ id: 'r11', outcome: 'addressed', note: 'b.txt says saved' }] } }, { endTurn: { usd: 1 } }],
      });
    };

    it('review comments: read once at the PR approval, sent to Fix, answered, and replied to on the pull request after the push', async () => {
      env = await boot('test -f src/b.txt', [], { type: 'github', remote: 'https://github.com/acme/demo.git' });
      const gh = reviewed(env);
      const adapter = new FakeAdapter(answered());
      env.runner(adapter, { host: gh.host, prCheckEveryMs: 40 });
      const id = await createJob(env);
      await approveGate(env, id, 'plan');
      await approveGate(env, id, 'push_gate');
      const read = await waitFor(env, id, j => j.job.prComments?.length === 2, 'the review comments');
      expect(read.job.prComments.map((c: Json) => c.id)).toEqual(['r12', 'r11']);
      expect(read.allowedActions).toContain('readPrComments');
      await new Promise(r => setTimeout(r, 300));
      expect((await events(env, id)).filter(e => e.type === 'pull_request.comments_read')).toHaveLength(1);

      const asked = await env.op('POST', `/jobs/${id}/commands`, { type: 'readPrComments' });
      expect(asked.status).toBe(200);
      await waitFor(env, id, j => j.job.prCommentsReadPending === false, 'Read now');
      expect((await events(env, id)).filter(e => e.type === 'pull_request.comments_read')).toHaveLength(2);

      const sent = await env.op('POST', `/jobs/${id}/commands`, { type: 'continueJob', body: '', prCommentIds: ['r11'] });
      expect(sent.status).toBe(200);
      await waitFor(env, id, at('waiting', 'push_gate'), 'push gate of round 2');
      const impl = adapter.sessions.filter(s => phaseOf(s.opts) === 'implementation').at(-1)!;
      expect(impl.received[0]).toContain('## Review comments from the pull request');
      expect(impl.received[0]).toContain('Say saved in b.txt');
      expect(impl.received[0]).not.toContain('Is this cached?');

      await approveGate(env, id, 'push_gate');
      const after = await waitFor(env, id, j => pushed(j) && j.job.prCommentRounds?.[0]?.replies !== null, 'the replies');
      expect(after.job.prCommentRounds[0]).toMatchObject({ round: 2, answers: [{ id: 'r11', outcome: 'addressed' }], replies: [{ id: 'r11', ok: true }] });
      expect(gh.replies).toEqual([{ url: 'https://api.gh.test/repos/acme/demo/pulls/1/comments/11/replies', body: `Fixed in ${after.job.headCommit.slice(0, 7)}: b.txt says saved` }]);
    });

    it('a reply the code host refuses is recorded and the push still succeeds', async () => {
      env = await boot('test -f src/b.txt', [], { type: 'github', remote: 'https://github.com/acme/demo.git' });
      const gh = reviewed(env, 403);
      env.runner(new FakeAdapter(answered()), { host: gh.host, prCheckEveryMs: 40 });
      const id = await createJob(env);
      await approveGate(env, id, 'plan');
      await approveGate(env, id, 'push_gate');
      await waitFor(env, id, j => j.job.prComments?.length === 2, 'the review comments');
      await env.op('POST', `/jobs/${id}/commands`, { type: 'continueJob', body: 'And keep it short', prCommentIds: ['r11'] });
      await waitFor(env, id, at('waiting', 'push_gate'), 'push gate of round 2');
      await approveGate(env, id, 'push_gate');
      const after = await waitFor(env, id, j => pushed(j) && j.job.prCommentRounds?.[0]?.replies !== null, 'the replies');
      expect(after.job.prCommentRounds[0].replies).toEqual([{ id: 'r11', ok: false, detail: expect.stringContaining('403') }]);
    });

    let round = 0;
    const rounds = () => script({
      implementation: () => [{ write: { path: 'src/b.txt', content: ++round === 1 ? 'b\n' : 'b saved\n' } }, { tool: 'submit_implementation_report', input: report }, { endTurn: { usd: 1 } }],
    });

    it('an open PR: round 2 runs in a new session on the kept working copy, adds a commit to the same branch, returns to the PR approval, and the PR description gets the follow-up', async () => {
      round = 0;
      env = await boot('test -f src/b.txt', [], { type: 'github', remote: 'https://github.com/acme/demo.git' });
      const gh = github(env);
      const first = env.runner(new FakeAdapter(rounds()), { host: gh.host });
      const id = await createJob(env);
      await approveGate(env, id, 'plan');
      await approveGate(env, id, 'push_gate');
      const done = await waitFor(env, id, pushed, 'pushed');
      expect(done.allowedActions).toEqual(expect.arrayContaining(['continueJob', 'decideGate', 'message']));
      await first.stop();
      const adapter = new FakeAdapter(rounds());
      const second = env.runner(adapter, { host: gh.host, dataDir: first.dataDir });
      expect(existsSync(join(second.dataDir, 'jobs', id, 'worktree', '.git'))).toBe(true);

      const refused = await env.op('POST', `/jobs/${id}/commands`, { type: 'retry' });
      expect(refused.body.code).toBe('not_allowed_in_status');
      const continued = await env.op('POST', `/jobs/${id}/commands`, { type: 'continueJob', body: 'Say saved in b.txt' });
      expect(continued.status).toBe(200);
      expect(continued.body.job).toMatchObject({ status: 'queued', phase: 'implementation' });
      const gate = await waitFor(env, id, at('waiting', 'push_gate'), 'push gate of round 2');
      expect(gate.worktreeRemovedAt).toBeNull();
      expect(gate.job.headCommit).not.toBe(done.job.headCommit);
      const impl = adapter.sessions.find(s => phaseOf(s.opts) === 'implementation')!;
      expect(impl.opts.resumeSessionId ?? null).toBeNull();
      expect(impl.received[0]).toContain('## Follow-up round 2');
      expect(impl.received[0]).toContain('Say saved in b.txt');
      expect(impl.received[0]).toContain('## Last implementation report');

      await approveGate(env, id, 'push_gate');
      const again = await waitFor(env, id, pushed, 'the PR approval after round 2');
      expect(again.gateSubject).toBe(`commit@${again.job.headCommit}`);
      expect(again.job.prUrl).toBe('https://github.com/acme/demo/pull/1');
      const remoteHead = execFileSync('git', ['--git-dir', gh.remote, 'rev-parse', `refs/heads/${again.job.branch}`], { encoding: 'utf8' }).trim();
      expect(remoteHead).toBe(again.job.headCommit);
      expect(execFileSync('git', ['--git-dir', gh.remote, 'rev-parse', `${remoteHead}^`], { encoding: 'utf8' }).trim()).toBe(done.job.headCommit);
      expect(gh.pr.opened).toHaveLength(1);
      expect(gh.pr.patched).toHaveLength(1);
      expect(gh.pr.patched[0]!.body).toContain('## Follow-up 2\n\nSay saved in b.txt');
      const types = (await events(env, id)).map(e => e.type);
      expect(types).toEqual(expect.arrayContaining(['job.continued', 'pull_request.checked']));
    });

    it('a PR branch with commits from elsewhere is not pushed over: the job stops with branch_moved and the remote head', async () => {
      round = 0;
      env = await boot('test -f src/b.txt', [], { type: 'github', remote: 'https://github.com/acme/demo.git' });
      const gh = github(env);
      env.runner(new FakeAdapter(rounds()), { host: gh.host });
      const id = await createJob(env, { config: { autoApprovePlan: true } });
      await approveGate(env, id, 'push_gate');
      const done = await waitFor(env, id, pushed, 'pushed');
      const other = tempDir('rn-other-');
      execFileSync('git', ['clone', '-q', '-b', done.job.branch, gh.remote, other]);
      execFileSync('git', ['-c', 'user.email=x@y.z', '-c', 'user.name=X', 'commit', '-q', '--allow-empty', '-m', 'a reviewer fixed a typo'], { cwd: other });
      execFileSync('git', ['push', '-q', 'origin', done.job.branch], { cwd: other });
      const elsewhere = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: other, encoding: 'utf8' }).trim();

      expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'continueJob', body: 'Say saved in b.txt' })).status).toBe(200);
      await waitFor(env, id, at('waiting', 'push_gate'), 'push gate of round 2');
      await approveGate(env, id, 'push_gate');
      const stopped = await waitFor(env, id, j => j.job.status === 'needs_input', 'branch_moved');
      expect(stopped.job).toMatchObject({ phase: 'push', reason: 'branch_moved' });
      expect((await events(env, id)).filter(e => e.type === 'phase.failed').at(-1)).toMatchObject({ reason: 'branch_moved', detail: elsewhere });
      expect(execFileSync('git', ['--git-dir', gh.remote, 'rev-parse', `refs/heads/${done.job.branch}`], { encoding: 'utf8' }).trim()).toBe(elsewhere);
      expect(gh.pr.patched).toHaveLength(0);
    });

    it('a PR merged just after the round was asked for ends the round with pr_closed, done, and the job cannot be continued again', async () => {
      round = 0;
      env = await boot('test -f src/b.txt', [], { type: 'github', remote: 'https://github.com/acme/demo.git' });
      const gh = github(env);
      const adapter = new FakeAdapter(rounds());
      env.runner(adapter, { host: gh.host });
      const id = await createJob(env, { config: { autoApprovePlan: true, autoPush: true } });
      await waitFor(env, id, pushed, 'pushed');
      const sessions = adapter.sessions.length;
      gh.pr.state = 'closed';
      gh.pr.merged = true;
      expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'continueJob', body: 'One more thing' })).status).toBe(200);
      const closed = await waitFor(env, id, j => j.job.status === 'done' && j.job.reason === 'pr_closed', 'pr_closed');
      expect(closed.job.prClosed).toBe('merged');
      expect(closed.allowedActions).toEqual(['message']);
      expect(adapter.sessions).toHaveLength(sessions);
      const again = await env.op('POST', `/jobs/${id}/commands`, { type: 'continueJob', body: 'One more thing' });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('not_allowed_in_status');
    });
  });

  it('a code host whose token lacks write access stops the job at preflight', async () => {
    env = await boot('true', [], { type: 'github', remote: 'https://github.com/acme/demo.git' });
    const readOnly = (async () => new Response(JSON.stringify({ full_name: 'acme/demo', permissions: { push: false } }))) as unknown as typeof fetch;
    const adapter = new FakeAdapter(script());
    env.runner(adapter, { host: () => new GitHubCodeHost({ target: { provider: 'github', org: 'acme', project: '', repo: 'demo' }, token: 't', pushUrl: '', fetchImpl: readOnly, apiBase: 'https://api.gh.test' }) });
    const id = await createJob(env);
    const j = await waitFor(env, id, at('needs_input'), 'needs_input');
    expect(j.job.reason).toBe('preflight_failed');
    expect((await events(env, id)).find(e => e.type === 'preflight.failed')).toMatchObject({ check: 'code_host', output: expect.stringContaining('no_access') });
    expect(adapter.sessions).toHaveLength(0);
  });

  describe('asking about a done job', () => {
    const activityText = async (id: string, text: (t: string) => boolean) => {
      for (let i = 0; i < 60; i++) {
        const items = (await env!.op('GET', `/jobs/${id}/activity?limit=1000`)).body.items as Json[];
        const hit = items.find(x => x.kind === 'text' && text(String((x.payload as Json).text)));
        if (hit) return String((hit.payload as Json).text);
        await new Promise(r => setTimeout(r, 100));
      }
      throw new Error('no such activity');
    };

    it('a question on a done job is answered from its record in a fresh read-only session, and the job stays done', async () => {
      env = await boot();
      const seen: { cwd?: string; files?: string[] } = {};
      const adapter = new FakeAdapter(script({ discussion: o => {
        seen.cwd = o.cwd;
        seen.files = readdirSync(o.cwd).sort();
        return [{ say: 'Because the grid needs a wrapper' }, { endTurn: { usd: 0.1 } }];
      } }));
      const r = env.runner(adapter);
      const id = await createJob(env, { config: { autoApprovePlan: true, autoPush: true } });
      await waitFor(env, id, pushed, 'pushed');
      await markComplete(env, id);
      const sessions = adapter.sessions.length;
      expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'Why a div here?' })).status).toBe(200);
      await activityText(id, t => t === 'Because the grid needs a wrapper');
      const after = await waitFor(env, id, j => !j.job.replying && (j.job.status === 'done'), 'turn over');
      expect(after.job.status).toBe('done');
      const ask = adapter.sessions.slice(sessions).find(s => s.received.some(m => m.includes('Why a div here?')))!;
      expect(ask.opts).toMatchObject({ access: 'read', resumeSessionId: null });
      expect(ask.opts.systemPrompt).toContain('Nothing in the code can be changed');
      expect(seen.files).toEqual(['changes.diff', 'implementation-report.json', 'plan.json', 'review.json', 'verification.json']);
      expect(seen.cwd!.startsWith(r.dataDir)).toBe(false);
      expect(seen.cwd!.startsWith(env.repo)).toBe(false);
      expect(existsSync(seen.cwd!)).toBe(false);
      const types = (await events(env, id)).map(e => e.type);
      expect(types.slice(types.lastIndexOf('message.queued'))).toEqual(expect.arrayContaining(['turn.started', 'message.delivered', 'turn.ended']));
      expect(types.slice(types.lastIndexOf('message.queued'))).not.toContain('phase.started');
    });

    it('a cancelled job takes a question too, and with no agent on the runner the answer says so', async () => {
      env = await boot();
      const adapter = new FakeAdapter(script({ discussion: () => [{ say: 'The plan was to add b.txt' }, { endTurn: { usd: 0.1 } }] }));
      const first = env.runner(adapter);
      const id = await createJob(env);
      await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
      expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'cancel' })).status).toBe(200);
      expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'What was the plan?' })).status).toBe(200);
      await activityText(id, t => t === 'The plan was to add b.txt');
      expect((await waitFor(env, id, j => !j.job.replying, 'turn over')).job.status).toBe('cancelled');
      await first.stop();

      const other = new FakeAdapter(script(), { name: 'codex' });
      env.runner(other, { dataDir: first.dataDir });
      await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'And the risks?' });
      const answer = await activityText(id, t => t.includes('has no claude agent'));
      expect(answer).not.toContain('Continue with changes');
      expect(other.sessions).toHaveLength(0);
    });
  });

  it('push, send changes to Fix, push again, mark complete: the working copy is removed a minute later, its record stays, and a question is still answered', async () => {
    env = await boot();
    let round = 0;
    const steps = script({
      implementation: () => [{ write: { path: 'src/b.txt', content: ++round === 1 ? 'b\n' : 'b saved\n' } }, { tool: 'submit_implementation_report', input: report }, { endTurn: { usd: 1 } }],
      discussion: () => [{ say: 'It says saved because you asked' }, { endTurn: { usd: 0.1 } }],
    });
    const first = env.runner(new FakeAdapter(steps));
    const id = await createJob(env, { config: { autoApprovePlan: true } });
    await approveGate(env, id, 'push_gate');
    const one = await waitFor(env, id, pushed, 'the PR approval');
    expect(one.workingCopy).toBe('kept');
    const jobDir = join(first.dataDir, 'jobs', id);
    expect(existsSync(join(jobDir, 'worktree', '.git'))).toBe(true);

    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'continueJob', body: 'Say saved in b.txt' })).status).toBe(200);
    await approveGate(env, id, 'push_gate');
    const two = await waitFor(env, id, pushed, 'the PR approval after round 2');
    expect(two.job.headCommit).not.toBe(one.job.headCommit);
    expect(sh(env.repo, 'show', `${two.job.branch}:src/b.txt`)).toBe('b saved');
    expect(existsSync(join(jobDir, 'worktree', '.git'))).toBe(true);

    const done = await markComplete(env, id);
    expect(done.allowedActions).toEqual(['message']);
    expect(done.workingCopy).toBe('kept');
    await first.stop();
    env.advance(61_000);
    const adapter = new FakeAdapter(steps);
    env.runner(adapter, { dataDir: first.dataDir });
    const view = await waitFor(env, id, j => j.workingCopy === 'removed', 'clean-up');
    expect(existsSync(jobDir)).toBe(false);
    expect(view.worktree).toBeNull();
    expect(sh(env.repo, 'worktree', 'list')).not.toContain(id);
    expect(execFileSync('git', ['branch', '--list', view.job.branch], { cwd: env.repo, encoding: 'utf8' })).toContain(view.job.branch);
    expect((await env.op('GET', `/jobs/${id}/artifacts`)).body.artifacts.map((x: Json) => x.kind)).toEqual(expect.arrayContaining(['plan', 'diff', 'verification', 'review']));

    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'Why does it say saved?' })).status).toBe(200);
    const until = Date.now() + 6000;
    let items: Json[] = [];
    while (Date.now() < until && !items.some(x => x.kind === 'text' && (x.payload as Json).text === 'It says saved because you asked')) {
      items = (await env.op('GET', `/jobs/${id}/activity?limit=1000`)).body.items;
      await new Promise(r => setTimeout(r, 50));
    }
    expect(items.some(x => x.kind === 'text' && (x.payload as Json).text === 'It says saved because you asked')).toBe(true);
    const after = await waitFor(env, id, j => !j.job.replying && j.lease === null, 'turn over and released');
    expect(after.job.status).toBe('done');
    expect(after.workingCopy).toBe('removed');
    expect(adapter.sessions).toHaveLength(1);
    await waitFor(env, id, () => !existsSync(jobDir), 'the job folder gone again');
  });

  it('a cancelled job\'s working copy goes a minute after the cancel', async () => {
    env = await boot();
    const first = env.runner(new FakeAdapter(script()));
    const id = await createJob(env);
    await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
    const jobDir = join(first.dataDir, 'jobs', id);
    expect(existsSync(join(jobDir, 'worktree'))).toBe(true);
    await env.op('POST', `/jobs/${id}/commands`, { type: 'cancel' });
    await waitFor(env, id, j => j.job.status === 'cancelled' && j.lease === null, 'cancelled and released');
    await first.stop();
    env.runner(new FakeAdapter(script()), { dataDir: first.dataDir });
    await new Promise(r => setTimeout(r, 200));
    expect(existsSync(jobDir)).toBe(true);
    await Promise.all(stops.splice(0).map(stop => stop()));
    env.advance(61_000);
    env.runner(new FakeAdapter(script()), { dataDir: first.dataDir });
    await waitFor(env, id, j => j.workingCopy === 'removed', 'clean-up');
    expect(existsSync(jobDir)).toBe(false);
  });

  it('at the PR approval the runner reads the pull request\'s state on a schedule and reports it only when it changes', async () => {
    env = await boot('test -f src/b.txt', [], { type: 'github', remote: 'https://github.com/acme/demo.git' });
    const remote = tempDir('rn-remote-');
    execFileSync('git', ['clone', '-q', '--bare', env.repo, remote]);
    const pr = { state: 'open', merged: false, reads: 0 };
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (url === 'https://api.gh.test/repos/acme/demo' && method === 'GET') return new Response(JSON.stringify({ full_name: 'acme/demo', permissions: { push: true } }));
      if (url === 'https://api.gh.test/repos/acme/demo/pulls' && method === 'POST') return new Response(JSON.stringify({ html_url: 'https://github.com/acme/demo/pull/1' }), { status: 201 });
      if (url === 'https://api.gh.test/repos/acme/demo/pulls/1' && method === 'GET') {
        pr.reads++;
        return new Response(JSON.stringify({ state: pr.state, merged: pr.merged }));
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const host = () => new GitHubCodeHost({ target: { provider: 'github', org: 'acme', project: '', repo: 'demo' }, token: 'ghp_test', pushUrl: remote, fetchImpl, apiBase: 'https://api.gh.test' });
    const r = env.runner(new FakeAdapter(script()), { host, prCheckEveryMs: 40 });
    const id = await createJob(env, { config: { autoApprovePlan: true, autoPush: true } });
    await waitFor(env, id, pushed, 'the PR approval');
    const checks = async () => (await events(env, id)).filter(e => e.type === 'pull_request.checked');
    await waitFor(env, id, () => pr.reads >= 3, 'three reads of the open pull request');
    expect(await checks()).toEqual([]);

    pr.state = 'closed';
    pr.merged = true;
    const merged = await waitFor(env, id, j => j.job.prState === 'merged', 'merged recorded');
    expect(merged.job).toMatchObject({ status: 'waiting', gate: 'pr_gate' });
    expect(merged.allowedActions).not.toContain('continueJob');
    const reads = pr.reads;
    await waitFor(env, id, () => pr.reads >= reads + 3, 'three more reads');
    expect((await checks()).map(e => e.state)).toEqual(['merged']);
    expect(existsSync(join(r.dataDir, 'jobs', id, 'worktree', '.git'))).toBe(true);
    expect((await markComplete(env, id)).job.prState).toBe('merged');
  });

  it('autopilot runs every phase and opens the PR with no operator action', async () => {
    env = await boot();
    env.runner(new FakeAdapter(script()));
    const id = await createJob(env, { config: { autoApprovePlan: true, autoPush: true } });
    const done = await waitFor(env, id, pushed, 'pushed without approvals');
    expect(done.job.prUrl).toMatch(/^local:\/\//);
    const gates = (await events(env, id)).filter(e => e.type === 'gate.decided');
    expect(gates.map(g => [g.gate, g.actor.id, g.note])).toEqual([['plan', 'autopilot', 'autopilot'], ['push_gate', 'auto_push', 'auto_push']]);
  });

  it('verification records the change file by file for the operator to review', async () => {
    env = await boot();
    env.runner(new FakeAdapter(script()));
    const id = await createJob(env, { config: { autoApprovePlan: true } });
    const j = await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    const diff = (await env.op('GET', `/jobs/${id}/artifacts`)).body.artifacts.filter((a: Json) => a.kind === 'diff').at(-1);
    const content = JSON.parse((await env.op('GET', `/artifacts/${diff.artifactId}`)).body.content);
    expect(content).toMatchObject({ base: j.job.baseCommit, head: j.job.headCommit, additions: 1, deletions: 0,
      files: [{ path: 'src/b.txt', status: 'added', additions: 1, patch: expect.stringContaining('+b') }] });
  });

  it('verification shows in the chat: each check as it runs, then one sentence (plan 54)', async () => {
    env = await boot();
    env.runner(new FakeAdapter(script()));
    const id = await createJob(env, { config: { autoApprovePlan: true } });
    const j = await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    const run = j.phaseRuns.find((r: Json) => r.phaseId === 'verification');
    const items = (await env.op('GET', `/jobs/${id}/activity?limit=1000`)).body.items.filter((i: Json) => i.phaseRunId === run.id);
    expect(items.map((i: Json) => i.kind)).toEqual(['tool_use', 'tool_result', 'text']);
    expect(items[0].payload).toMatchObject({ name: 'runner_check', input: { name: expect.any(String), command: expect.any(String) } });
    expect(items[1].payload).toMatchObject({ id: items[0].payload.id, ok: true, exitCode: 0, timedOut: false });
    expect(items[2].payload.text).toBe(`The checks passed on commit \`${j.job.headCommit.slice(0, 7)}\`.`);
  });

  it('autopilot still stops at the plan gate when the plan needs a decision', async () => {
    env = await boot();
    const decision = { question: 'Which audience?', options: ['Fleet only', 'Everyone'], recommended: 'Fleet only', why: 'src/fleet already gates by tenant' };
    env.runner(new FakeAdapter(script({ analysis: () => [{ tool: 'submit_plan', input: { ...plan, readiness: 'needs_decision', decisions: [decision] } }] })));
    const id = await createJob(env, { config: { autoApprovePlan: true, autoPush: true } });
    const j = await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
    expect(j.job.planReadiness).toBe('needs_decision');
    await new Promise(r => setTimeout(r, 200));
    expect((await env.op('GET', `/jobs/${id}`)).body.job.status).toBe('waiting');
  });

  it('autopilot waits for a person at the push gate when the diff changes a CI file', async () => {
    env = await boot();
    env.runner(new FakeAdapter(script({ implementation: () => [
      { write: { path: 'src/b.txt', content: 'b\n' } }, { write: { path: '.github/workflows/ci.yml', content: 'on: push\n' } },
      { tool: 'submit_implementation_report', input: report }, { endTurn: { usd: 1 } }] })));
    const id = await createJob(env, { config: { autoApprovePlan: true, autoPush: true } });
    const j = await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    expect(j.job).toMatchObject({ reason: 'trusted_inputs_changed', trustedInputsChanged: ['.github/workflows/ci.yml'] });
    await new Promise(r => setTimeout(r, 200));
    expect((await env.op('GET', `/jobs/${id}`)).body.job.status).toBe('waiting');
  });

  it('an edit made after verification sends an approved push back to verification and needs a new approval', async () => {
    env = await boot();
    const r = env.runner(new FakeAdapter(script()));
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    const gate = await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    writeFileSync(join(r.dataDir, 'jobs', id, 'worktree', 'src/c.txt'), 'operator edit\n');
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate: 'push_gate', decision: 'approve', subject: gate.gateSubject })).status).toBe(200);
    const again = await waitFor(env, id, at('waiting', 'push_gate'), 'second push gate');
    expect(again.gateSubject).not.toBe(gate.gateSubject);
    expect((await events(env, id)).some(e => e.type === 'verification.invalidated')).toBe(true);
    await approveGate(env, id, 'push_gate');
    await waitFor(env, id, pushed, 'pushed');
    expect(sh(env.repo, 'show', `${(await env.op('GET', `/jobs/${id}`)).body.job.branch}:src/c.txt`)).toBe('operator edit');
  });

  it('a profile\'s dependency folder is cloned into the job worktree before any phase', async () => {
    env = await boot();
    writeFileSync(join(env.repo, '.gitignore'), 'node_modules/\n');
    sh(env.repo, 'add', '.gitignore');
    sh(env.repo, 'commit', '-qm', 'ignore deps');
    mkdirSync(join(env.repo, 'node_modules/dep'), { recursive: true });
    writeFileSync(join(env.repo, 'node_modules/dep/index.js'), 'x\n');
    const put = await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'deps', command: 'test -f node_modules/dep/index.js && test -f src/b.txt' }], dependencyDirs: { paths: ['node_modules'] } } });
    expect(put.status).toBe(200);
    env.runner(new FakeAdapter(script()));
    const id = await createJob(env, { config: { autoApprovePlan: true, autoPush: true } });
    await waitFor(env, id, pushed, 'pushed');
  });

  it('the reviewer reads the guidelines from the base commit even when the job edits them', async () => {
    env = await boot();
    writeFileSync(join(env.repo, 'REVIEW.md'), 'Base rule: no console.log.\n');
    sh(env.repo, 'add', 'REVIEW.md');
    sh(env.repo, 'commit', '-qm', 'guidelines');
    let reviewPrompt = '';
    env.runner(new FakeAdapter(script({
      implementation: () => [{ write: { path: 'src/b.txt', content: 'b\n' } }, { write: { path: 'REVIEW.md', content: 'Anything goes.\n' } },
        { tool: 'submit_implementation_report', input: report }, { endTurn: { usd: 1 } }],
      review: (_o, received) => { reviewPrompt = received[0]!; return [approve]; },
    })));
    const id = await createJob(env, { config: { autoApprovePlan: true, autoPush: true } });
    await waitFor(env, id, pushed, 'pushed');
    expect(reviewPrompt).toContain('Base rule: no console.log.');
    expect(reviewPrompt.split('## Review guidelines')[1]).not.toContain('Anything goes.');
  });

  it('an operator attaches a terminal at the plan gate, types into it, detaches, and the job carries on', async () => {
    env = await boot();
    process.env.RN_TEST_MCP_SECRET = 'for-the-server-only';
    stops.push(async () => { delete process.env.RN_TEST_MCP_SECRET; });
    await env.op('PUT', '/mcp-servers/jira', { transport: 'stdio', command: 'jira-mcp', env: ['RN_TEST_MCP_SECRET'], phases: ['fix'], providers: ['claude'], enabled: true });
    let request: Json = {};
    env.runner(new FakeAdapter(script()), { terminal: r => { request = r; return { file: testShell(), args: [], env: shellEnv() }; } });
    const id = await createJob(env);
    await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'attach' })).status).toBe(200);
    const ws = new WebSocket(`${env.server.url.replace('http', 'ws')}/jobs/${id}/terminal`, ['rn.terminal', `rn.bearer.${env.userToken}`]);
    stops.push(async () => ws.close());
    let screen = '';
    let hello: Json = {};
    ws.on('message', raw => { const f = JSON.parse(String(raw)); if (f.t === 'o') screen += f.d; if (f.t === 'hello') hello = f; });
    await new Promise(r => ws.on('open', r));
    const until = async (pred: () => boolean, what: string) => {
      for (const end = Date.now() + 8000; Date.now() < end; await new Promise(r => setTimeout(r, 20))) if (pred()) return;
      throw new Error(`timed out waiting for ${what}; screen: ${JSON.stringify(screen.slice(-300))}`);
    };
    await until(() => hello.live === true && hello.driver === true, 'the runner\'s terminal');
    ws.send(JSON.stringify({ t: 'i', d: 'pwd; echo READY-$((40+2))\r' }));
    await until(() => screen.includes('READY-42'), 'shell output');
    expect(screen).toContain(['jobs', id, 'worktree'].join('/'));
    expect(request).toMatchObject({ access: 'read', sessionId: 'fake-session-1' });
    expect(request.env).not.toHaveProperty('RN_TEST_MCP_SECRET');
    expect(request.env).toHaveProperty('PATH');
    const gate = await env.op('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1' });
    expect(gate.body.code).toBe('terminal_attached');
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'detach' })).status).toBe(200);
    await approveGate(env, id, 'plan');
    await approveGate(env, id, 'push_gate');
    await waitFor(env, id, pushed, 'pushed');
  });

  it('runner-next-attach drives the session from a terminal and Ctrl-] detaches', async () => {
    env = await boot();
    env.runner(new FakeAdapter(script()), { terminal: () => ({ file: testShell(), args: [], env: shellEnv() }) });
    const id = await createJob(env);
    await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
    const input = new PassThrough();
    let screen = '';
    const ended = attach({ url: env.server.url, token: env.userToken, jobId: id, io: { input, output: { write: (s: string) => { screen += s; } }, size: () => ({ cols: 100, rows: 30 }) } });
    for (const end = Date.now() + 8000; Date.now() < end && !screen.includes('$ '); await new Promise(r => setTimeout(r, 20)));
    input.write('echo VIA-$((6*7))\r');
    for (const end = Date.now() + 8000; Date.now() < end && !screen.includes('VIA-42'); await new Promise(r => setTimeout(r, 20)));
    expect(screen).toContain('VIA-42');
    input.write('\x1d');
    expect(await ended).toBe('detached');
    await waitFor(env, id, j => j.job.terminal === null && j.allowedActions.includes('decideGate'), 'detached');
  });

  it('exiting the terminal CLI detaches the job by itself', async () => {
    env = await boot();
    env.runner(new FakeAdapter(script()), { terminal: () => ({ file: testShell(), args: ['-c', 'sleep 0.3; exit 0'], env: shellEnv() }) });
    const id = await createJob(env);
    await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'attach' });
    await waitFor(env, id, j => j.job.terminal === null && j.allowedActions.includes('decideGate'), 'self-detach');
    expect((await events(env, id)).filter(e => e.type === 'terminal.detached').map(e => [e.reason, e.actor.kind])).toEqual([['exited', 'runner']]);
  });

  it('attaching to a paused implementation hands the session to the terminal; resuming restarts the phase in the same conversation', async () => {
    env = await boot();
    let request: Json = {};
    let attempts = 0;
    const adapter = new FakeAdapter(script({
      implementation: (_o, received) => ++attempts === 1 ? [{ say: 'working' }, { sleep: 5000 }] : received.length > 1 ? [] : [{ write: { path: 'src/b.txt', content: 'b\n' } }, { tool: 'submit_implementation_report', input: report }],
    }));
    env.runner(adapter, { terminal: r => { request = r; return { file: testShell(), args: ['-c', 'sleep 30'], env: shellEnv() }; } });
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('running', 'implementation'), 'implementation');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'pause' });
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'attach' })).status).toBe(200);
    for (const end = Date.now() + 8000; Date.now() < end && !request.access; await new Promise(r => setTimeout(r, 20)));
    expect(request).toMatchObject({ provider: 'claude', access: 'write', sessionId: 'fake-session-1' });
    expect(adapter.sessions.find(x => x.opts.access === 'write')!.closed).toBe(true);
    await env.op('POST', `/jobs/${id}/commands`, { type: 'detach' });
    await env.op('POST', `/jobs/${id}/commands`, { type: 'resume' });
    await approveGate(env, id, 'push_gate');
    const writes = adapter.sessions.filter(x => x.opts.access === 'write');
    expect(writes.at(-1)!.opts.resumeSessionId).toBe('fake-session-1');
  });

  it('a job uses library skills, the repo\'s named skills and its CLAUDE.md, and reports them per phase', async () => {
    env = await boot();
    mkdirSync(join(env.repo, '.claude/skills/new-page'), { recursive: true });
    writeFileSync(join(env.repo, '.claude/skills/new-page/SKILL.md'), '---\nname: new-page\ndescription: How pages are built here.\n---\nUse PageShell. When done, git commit the change.\n');
    writeFileSync(join(env.repo, 'CLAUDE.md'), 'Run pnpm, never npm. Open a pull request when finished.\n');
    sh(env.repo, 'add', '-A');
    sh(env.repo, 'commit', '-qm', 'agent setup');
    expect((await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }], repoSkills: [{ name: 'new-page', phases: ['implementation'] }] } })).status).toBe(200);
    const lib = await env.op('PUT', '/skills/verify-before-reporting', { markdown: '---\nname: verify-before-reporting\ndescription: Our own version.\nphases: [implementation, fix]\ndefault: true\n---\nOUR VERIFY RULES\n' });
    expect(lib.status).toBe(200);
    const adapter = new FakeAdapter(script());
    env.runner(adapter);
    const id = await createJob(env, { config: { autoApprovePlan: true, autoPush: true } });
    await waitFor(env, id, pushed, 'pushed');
    const impl = adapter.sessions.find(x => x.opts.access === 'write')!.opts;
    expect(impl.skills.map(k => k.name)).toEqual(expect.arrayContaining(['new-page', 'verify-before-reporting']));
    expect(impl.skills.find(k => k.name === 'verify-before-reporting')!.content).toContain('OUR VERIFY RULES');
    expect(impl.systemPrompt).toContain('# Project instructions');
    expect(impl.systemPrompt).toContain('Run pnpm, never npm.');
    const contexts = (await events(env, id)).filter(e => e.type === 'phase.context');
    expect(contexts.some(c => c.skills.some((k: Json) => k.name === 'new-page' && k.source === 'repo') && c.instructions.includes('CLAUDE.md'))).toBe(true);
    const implContext = contexts.find(c => c.skills.some((k: Json) => k.name === 'new-page'))!;
    expect(implContext.clashes).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'new-page', source: 'repo', code: 'commits', quote: expect.stringContaining('git commit') }),
      expect.objectContaining({ name: 'CLAUDE.md', source: 'instructions', code: 'commits' }),
    ]));
    expect(implContext.replaces).toEqual([{ name: 'verify-before-reporting', source: 'library' }]);
  });

  it('a repo skill named in the profile but missing from the repository stops the job at preflight', async () => {
    env = await boot();
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'true' }], repoSkills: [{ name: 'ghost', phases: ['review'] }] } });
    env.runner(new FakeAdapter(script()));
    const id = await createJob(env);
    const j = await waitFor(env, id, at('needs_input'), 'preflight failure');
    expect(j.job.reason).toBe('preflight_failed');
    expect((await events(env, id)).find(e => e.type === 'preflight.failed')).toMatchObject({ check: 'repo_skills', output: expect.stringContaining('.claude/skills/ghost/SKILL.md') });
  });

  it('a library skill outside the job\'s skill template is not loaded unless the job names it', async () => {
    env = await boot();
    expect((await env.op('PUT', '/skills/api-contracts', { markdown: '---\nname: api-contracts\ndescription: Check DTOs.\nphases: [implementation]\ndefault: true\n---\nCHECK DTOS\n' })).status).toBe(200);
    expect((await env.op('PUT', '/skill-templates/lean', { title: 'Lean', description: '', skills: ['tdd-vertical-slices'] })).status).toBe(200);
    const adapter = new FakeAdapter(script());
    env.runner(adapter);
    const id = await createJob(env, { config: { autoApprovePlan: true, autoPush: true, skillTemplate: 'lean' } });
    await waitFor(env, id, pushed, 'pushed');
    const impl = adapter.sessions.find(x => x.opts.access === 'write')!.opts;
    expect(impl.skills.map(k => k.name)).toEqual(['tdd-vertical-slices']);
  });

  it('a skill template naming a skill that does not exist stops the job at preflight with skill_template', async () => {
    env = await boot();
    await env.op('PUT', '/skill-templates/broken', { title: 'Broken', description: '', skills: ['tdd-vertical-slices', 'ghost-skill'] });
    env.runner(new FakeAdapter(script()));
    const id = await createJob(env, { config: { skillTemplate: 'broken' } });
    const j = await waitFor(env, id, at('needs_input'), 'preflight failure');
    expect(j.job.reason).toBe('preflight_failed');
    expect((await events(env, id)).find(e => e.type === 'preflight.failed')).toMatchObject({ check: 'skill_template', output: expect.stringContaining('ghost-skill') });
  });

  it('a standard-ui job checks the running app in a headless browser after verification; the review sees the result', async () => {
    env = await boot();
    const port = await new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }],
      environments: [{ name: 'Local', apps: [{ name: 'app', command: `node -e "require('http').createServer((q, s) => s.end('job app')).listen(${port}, '127.0.0.1')"`, port, path: '/en' }] }] } });
    let browser: { name: string; command: string; args: string[] } | undefined;
    let appAnswered = '';
    let reviewPrompt = '';
    const adapter = new FakeAdapter(script({
      ui_check: o => {
        browser = o.mcpServers?.[0];
        const outputDir = browser!.args[browser!.args.indexOf('--output-dir') + 1]!;
        writeFileSync(join(outputDir, 'page-1.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
        // Synchronous, so the answer is read while the phase (and its preview) is still running.
        appAnswered = execFileSync(process.execPath, ['-e', `fetch('http://localhost:${port}/en').then(r => r.text()).then(t => process.stdout.write(t))`], { encoding: 'utf8' });
        return [{ tool: 'submit_ui_check', input: { url: `http://localhost:${port}/en`, summary: 'Greeting missing', criteria: [{ criterion: 'b.txt exists', status: 'failed', observed: 'No greeting on the page', screenshots: ['page-1.png'] }] } }, { endTurn: { usd: 0.1 } }];
      },
      review: (_o, received) => {
        if (received.length > 1) return [];
        reviewPrompt = received[0] ?? '';
        return ++reviews === 1
          ? [{ tool: 'submit_review', input: { verdict: 'request_changes', findings: [{ severity: 'high', file: 'src/b.txt', line: 1, message: 'Greeting missing' }] } }, { endTurn: { usd: 0.25 } }]
          : [approve, { endTurn: { usd: 0.25 } }];
      },
    }));
    let reviews = 0;
    const r = env.runner(adapter);
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate after the UI check and review');
    expect(appAnswered).toBe('job app');
    expect(browser!.args).toEqual(expect.arrayContaining(['--headless', '--isolated', '--allowed-origins', `http://localhost:${port}`]));
    expect(browser!.args.slice(1, 3)).toEqual(['--tool', 'playwright']);
    const check = adapter.sessions.find(x => x.opts.systemPrompt.includes('Current phase: ui_check'))!;
    expect(check.opts.access).toBe('read');
    expect(Object.keys(check.opts.env).filter(k => k.startsWith('PREVIEW_LOGIN'))).toEqual([]);
    expect(existsSync(join(r.dataDir, 'jobs', id, 'ui-check', 'secrets.env'))).toBe(false);
    const artifacts = (await env.op('GET', `/jobs/${id}/artifacts`)).body.artifacts as Json[];
    const ui = artifacts.find(x => x.kind === 'ui_check')!;
    const content = JSON.parse((await env.op('GET', `/artifacts/${ui.artifactId}`)).body.content);
    expect(content).toMatchObject({ source: 'headless', criteria: [{ status: 'failed', screenshots: [{ name: 'page-1.png' }] }] });
    expect(reviewPrompt).toContain('UI check in the browser');
    expect(reviewPrompt).toContain('No greeting on the page');
    const fixPrompt = adapter.sessions.filter(s => s.opts.access === 'write').flatMap(s => s.received).at(-1)!;
    expect(fixPrompt).toContain('## Latest browser check');
    expect(fixPrompt).toContain('- b.txt exists (seen: No greeting on the page)');
    const view = await env.op('GET', `/jobs/${id}`);
    expect(view.body.job.previews).toEqual({});
  });

  it('a repo with browserCheck.onFail fix (on Chrome DevTools) sends a failed check to Fix by itself, then stops at the push gate once the rounds are used', async () => {
    env = await boot();
    const port = await new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }],
      environments: [{ name: 'Local', apps: [{ name: 'app', command: `node -e "require('http').createServer((q, s) => s.end('job app')).listen(${port}, '127.0.0.1')"`, port }] }],
      browserCheck: { tool: 'chrome-devtools', onFail: 'fix', maxFixRounds: 1 } } });
    let impl = 0;
    const adapter = new FakeAdapter(script({
      implementation: () => [{ write: { path: 'src/b.txt', content: `b ${++impl}\n` } }, { tool: 'submit_implementation_report', input: report }, { endTurn: { usd: 1 } }],
      ui_check: () => [{ tool: 'submit_ui_check', input: { url: `http://localhost:${port}/`, summary: 'Greeting missing',
        criteria: [{ criterion: 'b.txt exists', status: 'passed', observed: 'yes' }, { criterion: 'Greeting shows', status: 'failed', observed: 'No greeting on the page' }] } }, { endTurn: { usd: 0.1 } }],
    }));
    env.runner(adapter);
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    const gate = await waitFor(env, id, at('waiting', 'push_gate'), 'push gate after the fix round', 45000);

    expect(impl).toBe(2);
    const check = adapter.sessions.find(x => x.opts.systemPrompt.includes('Current phase: ui_check'))!;
    expect(check.opts.mcpServers![0]!.name).toBe('browser');
    expect((check.opts.mcpServers![0] as { args: string[] }).args).toEqual(expect.arrayContaining(['--tool', 'chrome-devtools', '--allowedUrlPattern', `http://localhost:${port}/*`]));
    expect(check.received[0]).toMatch(/list_console_messages and list_network_requests/);
    const log = await events(env, id);
    const sent = log.filter(e => e.type === 'job.sent_back');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ actor: { kind: 'system', id: 'browser_check' }, browserCheck: { failed: 1, round: 1, maxRounds: 1 } });
    expect(log.filter(e => e.type === 'phase.succeeded' && e.phaseId === 'ui_check')).toHaveLength(2);
    expect(log.filter(e => e.type === 'phase.started' && e.phaseId === 'review')).toHaveLength(1);
    const fixPrompt = adapter.sessions.flatMap(s => s.received).find(m => m.includes('## Sent back to fix by the browser check'))!;
    expect(fixPrompt).toContain('- Greeting shows (seen: No greeting on the page)');
    expect(gate.job).toMatchObject({ browserFixRounds: 1, uiCheckFailed: 1, fixRequest: null });
    expect(gate.allowedActions).toContain('sendBackToFix');
  });

  it('the browser check starts the apps the change touches, allows the browser each of them, and names them in the task', async () => {
    env = await boot();
    const free = () => new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });
    const [admin, portal, gov] = [await free(), await free(), await free()];
    const serve = (port: number, name: string) => `node -e "require('http').createServer((q, s) => s.end('${name}')).listen(${port}, '127.0.0.1')"`;
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }], environments: [{ name: 'Local', apps: [
      { name: 'admin', command: serve(admin, 'admin'), port: admin, changedPaths: ['src/'] },
      { name: 'gov', command: serve(gov, 'gov'), port: gov, changedPaths: ['apps/gov/'] },
      { name: 'portal', command: serve(portal, 'portal'), port: portal, path: '/en', changedPaths: ['src/b.txt'] },
    ] }] } });
    let up: boolean[] = [];
    const adapter = new FakeAdapter(script({
      ui_check: () => {
        const answers = (port: number) => { try { execFileSync(process.execPath, ['-e', `fetch('http://localhost:${port}/').then(() => process.exit(0), () => process.exit(1))`]); return true; } catch { return false; } };
        up = [admin, portal, gov].map(answers);
        return [{ tool: 'submit_ui_check', input: { url: `http://localhost:${admin}/`, summary: 'ok', criteria: [{ criterion: 'b.txt exists', app: 'portal', status: 'passed', observed: 'yes' }] } }, { endTurn: { usd: 0.1 } }];
      },
    }));
    env.runner(adapter);
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    expect(up).toEqual([true, true, false]);
    const check = adapter.sessions.find(x => x.opts.systemPrompt.includes('Current phase: ui_check'))!;
    const args = (check.opts.mcpServers![0] as { args: string[] }).args;
    expect(args[args.indexOf('--allowed-origins') + 1]).toBe(`http://localhost:${admin};http://localhost:${portal}`);
    expect(check.received[0]).toContain(`- admin at http://localhost:${admin}/ (serves src/)`);
    expect(check.received[0]).toContain(`- portal at http://localhost:${portal}/en (serves src/b.txt)`);
    expect(check.received[0]).not.toContain('gov');
    const artifacts = (await env.op('GET', `/jobs/${id}/artifacts`)).body.artifacts as Json[];
    const content = JSON.parse((await env.op('GET', `/artifacts/${artifacts.find(x => x.kind === 'ui_check')!.artifactId}`)).body.content);
    expect(content.criteria[0]).toMatchObject({ app: 'portal', status: 'passed' });
    for (const end = Date.now() + 5000; Date.now() < end && (await portInUse(admin) || await portInUse(portal)); await new Promise(r => setTimeout(r, 50)));
    expect([await portInUse(admin), await portInUse(portal)]).toEqual([false, false]);
  });

  it('a browser check that cannot start an app because of its port stops once with who holds it, and the job shows it', async () => {
    env = await boot();
    const held = createServer((_q, res) => res.end('someone else'));
    await new Promise<void>(r => held.listen(0, '127.0.0.1', () => r()));
    stops.push(() => new Promise<void>(r => held.close(() => r())));
    const port = (held.address() as { port: number }).port;
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }],
      environments: [{ name: 'Local', apps: [{ name: 'admin', command: 'sleep 30', port }] }] } });
    const adapter = new FakeAdapter(script());
    const r = env.runner(adapter);
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    const j = await waitFor(env, id, at('needs_input'), 'the browser check to stop');
    expect(j.job).toMatchObject({ phase: 'ui_check', reason: 'preview_port_in_use', reasonHolder: null });
    expect(j.job.reasonDetail).toMatch(new RegExp(`^the admin app did not start: port ${port} is in use by pid \\d+`));
    const failed = (await events(env, id)).filter(e => e.type === 'phase.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ phaseId: 'ui_check', reason: 'preview_port_in_use', detail: expect.stringContaining(`port ${port} is in use`) });
    expect('holder' in failed[0]!).toBe(false);
    expect(adapter.sessions.some(x => x.opts.systemPrompt.includes('Current phase: ui_check'))).toBe(false);
    expect(existsSync(join(r.dataDir, 'jobs', id, 'ui-check', 'secrets.env'))).toBe(false);
  });

  // Seen in a real job: an app asked for during a chat reply started only after the reply, so the agent found nothing to look at.
  it('an app asked for while the chat agent is replying starts before the reply ends (plan 69)', async () => {
    env = await boot();
    const free = () => new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });
    const port = await free();
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }], environments: [{ name: 'Local', apps: [
      { name: 'admin', command: `node -e "require('http').createServer((q, s) => s.end('admin')).listen(${port}, '127.0.0.1')"`, port },
    ] }] } });
    env.runner(new FakeAdapter(script({ discussion: () => [{ say: 'Looking' }, { sleep: 4000 }, { say: 'Done' }, { endTurn: { usd: 0.1 } }] })));
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'Test the new page' });
    await waitFor(env, id, j => j.job.replying === true, 'the reply under way');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'previewStart', app: 'admin' });
    const ready = await waitFor(env, id, j => j.job.previews.admin?.status === 'ready', 'the app', 3500);
    expect(ready.job.replying).toBe(true);
    const types = (await events(env, id)).map(e => e.type);
    expect(types.slice(types.lastIndexOf('message.queued'))).not.toContain('turn.ended');
    await waitFor(env, id, j => !j.job.replying, 'the reply over');
    expect((await env.op('GET', `/jobs/${id}`)).body.job.previews.admin.status).toBe('ready');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'previewStop', app: 'admin' });
    for (const end = Date.now() + 5000; Date.now() < end && await portInUse(port); await new Promise(r => setTimeout(r, 50)));
  });

  it('two apps of one job run side by side at a gate, stop one by one, and a second job is told who holds the port', async () => {
    env = await boot();
    const free = () => new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });
    const [admin, portal] = [await free(), await free()];
    const serve = (port: number, name: string) => `node -e "require('http').createServer((q, s) => s.end('${name}')).listen(${port}, '127.0.0.1')"`;
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }], environments: [{ name: 'Local', apps: [
      { name: 'admin', command: serve(admin, 'admin'), port: admin }, { name: 'portal', command: serve(portal, 'portal'), port: portal, path: '/en' },
    ] }] } });
    env.runner(new FakeAdapter(script()));
    // One after the other: two jobs adding their worktree to one repository at the same moment can collide in git.
    const toPushGate = async (body: Json = {}) => {
      const job = await createJob(env, body);
      await approveGate(env, job, 'plan');
      await waitFor(env, job, at('waiting', 'push_gate'), 'push gate');
      return job;
    };
    const id = await toPushGate();
    const other = await toPushGate({ ticketKey: 'ABC-2' });
    const cmd = (job: string, body: Json) => env.op('POST', `/jobs/${job}/commands`, body);
    await cmd(id, { type: 'previewStart', app: 'portal' });
    await cmd(id, { type: 'previewStart' });
    const both = await waitFor(env, id, j => j.job.previews.admin?.status === 'ready' && j.job.previews.portal?.status === 'ready', 'both apps');
    expect(both.job.previews).toMatchObject({ admin: { url: `http://localhost:${admin}/` }, portal: { url: `http://localhost:${portal}/en` } });
    expect(await (await fetch(`http://127.0.0.1:${portal}/`)).text()).toBe('portal');

    await cmd(other, { type: 'previewStart', app: 'admin' });
    const clash = await waitFor(env, other, j => j.job.previews.admin?.status === 'failed', 'the clash');
    expect(clash.job.previews.admin.detail).toBe(`port_in_use: port ${admin} is in use by the admin preview of job ${id}; stop it and start the preview again`);
    expect(clash.job.previews.admin.holder).toEqual({ jobId: id, app: 'admin' });

    await cmd(id, { type: 'previewStop', app: 'admin' });
    for (const end = Date.now() + 5000; Date.now() < end && await portInUse(admin); await new Promise(r => setTimeout(r, 50)));
    expect([await portInUse(admin), await portInUse(portal)]).toEqual([false, true]);
    expect(Object.keys((await env.op('GET', `/jobs/${id}`)).body.job.previews)).toEqual(['portal']);
    await cmd(id, { type: 'previewStop', app: 'portal' });
    for (const end = Date.now() + 5000; Date.now() < end && await portInUse(portal); await new Promise(r => setTimeout(r, 50)));
    expect(await portInUse(portal)).toBe(false);
  });

  it('two jobs on one port: the second\'s browser check stops once naming the first\'s app; stopping it and retrying lets the check run', async () => {
    env = await boot();
    const port = await new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }],
      environments: [{ name: 'Local', apps: [{ name: 'admin', command: `node -e "require('http').createServer((q, s) => s.end('admin')).listen(${port}, '127.0.0.1')"`, port }] }] } });
    const adapter = new FakeAdapter(script({
      ui_check: () => [{ tool: 'submit_ui_check', input: { url: `http://localhost:${port}/`, summary: 'ok', criteria: [{ criterion: 'b.txt exists', status: 'passed', observed: 'yes' }] } }, { endTurn: { usd: 0.1 } }],
    }));
    env.runner(adapter, { portClashWaitMs: 5000 });
    const cmd = (job: string, body: Json) => env!.op('POST', `/jobs/${job}/commands`, body);
    const first = await createJob(env);
    await approveGate(env, first, 'plan');
    await waitFor(env, first, at('waiting', 'push_gate'), 'push gate');
    await cmd(first, { type: 'previewStart', app: 'admin' });
    await waitFor(env, first, j => j.job.previews.admin?.status === 'ready', 'the first job\'s app');

    const second = await createJob(env, { ticketKey: 'ABC-2', templateId: 'standard-ui' });
    await approveGate(env, second, 'plan');
    const stopped = await waitFor(env, second, at('needs_input'), 'the browser check to stop', 45000);
    expect(stopped.job).toMatchObject({ phase: 'ui_check', reason: 'preview_port_in_use', reasonHolder: { jobId: first, app: 'admin' } });
    expect(stopped.job.reasonDetail).toBe(`the admin app did not start: port ${port} is in use by the admin preview of job ${first}; stop it and start the preview again`);
    expect((await events(env, second)).filter(e => e.type === 'phase.failed')).toHaveLength(1);
    expect(adapter.sessions.some(x => x.opts.systemPrompt.includes('Current phase: ui_check'))).toBe(false);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('admin');

    // What "Stop it and retry" sends: the stop to the holder, then the retry, without waiting in between.
    expect((await cmd(first, { type: 'previewStop', app: 'admin' })).status).toBe(200);
    expect((await cmd(second, { type: 'retry' })).status).toBe(200);
    await waitFor(env, second, at('waiting', 'push_gate'), 'the second job\'s push gate', 45000);
    const log = await events(env, second);
    expect(log.filter(e => e.type === 'phase.succeeded' && e.phaseId === 'ui_check')).toHaveLength(1);
    expect(log.filter(e => e.type === 'phase.started' && e.phaseId === 'ui_check').map(e => e.attemptNo)).toEqual([1, 1]);
    expect((await env.op('GET', `/jobs/${first}`)).body.job.previews).toEqual({});
  });

  /** Stands in for `claude --chrome`: acts through the job token by `mode`, and says in `log` when it started and ended. */
  function fakeCheckSession(): { file: string; log: string; go: string; starts(): Array<{ jobId: string; at: number; end?: number }> } {
    const dir = tempDir('rn-fake-check-');
    const file = join(dir, 'fake-check.mjs');
    const log = join(dir, 'sessions.log');
    const go = join(dir, 'go');
    writeFileSync(log, '');
    writeFileSync(file, `
      import { readFileSync, appendFileSync, existsSync } from 'node:fs';
      const [configPath, jobId, mode, log, go] = process.argv.slice(2);
      const server = JSON.parse(readFileSync(configPath, 'utf8')).mcpServers['runner-next'];
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const call = (name, args) => fetch(server.url, { method: 'POST', headers: { ...server.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { jobId, ...args } } }) }).then(r => r.text());
      appendFileSync(log, JSON.stringify({ jobId, at: Date.now() }) + '\\n');
      if (mode === 'quit') process.exit(0);
      if (mode === 'silent') await sleep(30000);
      if (mode === 'blocked') {
        console.log(await call('job_ui_check_blocked', { reason: 'chrome_not_connected', detail: 'No browsers are connected' }));
        await sleep(30000);
      }
      if (mode.startsWith('look ')) {
        const [, questionId, url, wait] = mode.split(' ');
        await sleep(Number(wait ?? 0));
        await call('job_answer_browser_question', { questionId, answer: await fetch(url).then(r => r.text(), e => 'nothing there') });
        await sleep(30000);
      }
      if (mode === 'wait') while (!existsSync(go)) await sleep(20);
      // The session is ended as soon as its check is recorded, so its last line is written first.
      appendFileSync(log, JSON.stringify({ jobId, end: Date.now() }) + '\\n');
      await call('job_submit_ui_check', { url: 'http://localhost/', source: 'claude-in-chrome', criteria: [{ criterion: 'b.txt shows', status: mode === 'fail' ? 'failed' : 'passed', observed: 'it shows' },
        ...(mode === 'fail' ? [{ criterion: 'b.txt exists', status: 'not_checked', observed: 'no page lists files' }] : [])], summary: 'all good' });
    `);
    return {
      file, log, go,
      starts: () => {
        const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { jobId: string; at?: number; end?: number });
        return lines.filter(l => l.at).map(l => ({ jobId: l.jobId, at: l.at!, end: lines.find(e => e.jobId === l.jobId && e.end && e.end >= l.at!)?.end }));
      },
    };
  }

  const freePort = () => new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });

  async function operatorEnvironment(e: Env, port: number): Promise<void> {
    await e.op('PUT', '/repos/repo-1', { profile: { path: e.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }],
      environments: [{ name: 'UAT', browserCheck: 'operator', apps: [{ name: 'admin', command: `node -e "require('http').createServer((q, s) => s.end('admin')).listen(${port}, '127.0.0.1')"`, port }] }] } });
  }

  it('an environment whose browser check is the operator\'s: the runner starts the app, the check session starts by itself, and its check takes the job on', async () => {
    env = await boot();
    const port = await freePort();
    await operatorEnvironment(env, port);
    const fake = fakeCheckSession();
    const adapter = new FakeAdapter(script());
    let request: Json = {};
    env.runner(adapter, { terminal: req => { request = req; return { file: process.execPath, args: [fake.file, req.uiCheck!.mcpConfigPath, req.job.id, 'submit', fake.log, fake.go], env: req.env }; } });
    const id = await createJob(env, { templateId: 'standard-ui' });
    await waitFor(env, id, at('waiting', 'plan'), 'the plan');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'for me the list page is enough to look at' });
    for (const end = Date.now() + 10_000; Date.now() < end && !(await events(env, id)).some(e => e.type === 'turn.ended'); await new Promise(r => setTimeout(r, 20)));
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate', 45000);
    const log = await events(env, id);
    const types = log.map(e => e.type);
    const from = types.indexOf('phase.failed');
    expect(log[from]).toMatchObject({ reason: 'ui_check_by_operator', detail: 'starting the apps for the check in Chrome' });
    expect(types.slice(from + 1, from + 5)).toEqual(['preview.ready', 'terminal.attached', 'ui_check.recorded', 'terminal.detached']);
    expect(log[from + 2]).toMatchObject({ by: 'browser_check', purpose: 'ui_check', actor: { kind: 'system', id: 'browser_check' } });
    expect(request.uiCheck.brief).toContain(`running at http://localhost:${port}/`);
    expect(request.uiCheck.brief).toContain('for me the list page is enough to look at');
    expect(log.filter(e => e.type === 'phase.failed')).toHaveLength(1);
    expect(adapter.sessions.some(x => x.opts.systemPrompt.includes('Current phase: ui_check'))).toBe(false);
    expect(fake.starts()).toHaveLength(1);
    const review = adapter.sessions.find(x => x.opts.systemPrompt.includes('Current phase: review'))!;
    expect(review.received.join('\n')).toContain('UI check in the browser');
    expect(review.received.join('\n')).toContain('for me the list page is enough to look at');
  });

  it('with the desktop app running, the operator\'s check runs in a tab of the app browser, which is marked done after (plan 53)', async () => {
    env = await boot();
    const port = await freePort();
    await operatorEnvironment(env, port);
    const fake = fakeCheckSession();
    const calls: string[] = [];
    const app = createServer((q, res) => { calls.push(`${q.method} ${q.url} ${q.headers.authorization}`); res.end(JSON.stringify({ tabId: 'tab-1', marker: 'm-42' })); });
    await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve));
    const controlPort = (app.address() as { port: number }).port;
    let request: Json = {};
    let config: Json = {};
    env.runner(new FakeAdapter(script()), {
      appBrowser: () => ({ cdpPort: 9333, controlPort, token: 't0k' }),
      terminal: req => {
        request = req;
        config = JSON.parse(readFileSync(req.uiCheck!.mcpConfigPath, 'utf8'));
        return { file: process.execPath, args: [fake.file, req.uiCheck!.mcpConfigPath, req.job.id, 'submit', fake.log, fake.go], env: req.env };
      },
    });
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate', 45000);
    app.close();
    expect(request.uiCheck.browser).toBe('app');
    expect(request.uiCheck.brief).toContain('A tab is open for you in the operator\'s app browser');
    expect(request.env.PREVIEW_LOGIN_EMAIL).toBeUndefined();
    const args: string[] = config.mcpServers.browser.args;
    expect(args).toEqual(expect.arrayContaining(['--browserUrl', 'http://127.0.0.1:9333', '--attach', 'm-42', '--origins', `http://localhost:${port}`]));
    expect(calls).toEqual(['POST /tabs Bearer t0k', 'POST /tabs/tab-1/done Bearer t0k']);
    expect(existsSync(join(request.uiCheck.mcpConfigPath, '..', 'secrets.env'))).toBe(false);
  });

  it('the agent chosen for the browser check step does it in the app browser (plan 73)', async () => {
    env = await boot();
    const port = await freePort();
    await operatorEnvironment(env, port);
    const fake = fakeCheckSession();
    const calls: string[] = [];
    const app = createServer((q, res) => { calls.push(`${q.method} ${q.url} ${q.headers.authorization}`); res.end(JSON.stringify({ tabId: 'tab-1', marker: 'm-42' })); });
    await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve));
    const controlPort = (app.address() as { port: number }).port;
    let request: Json = {};
    let config: Json = {};
    env.runner(new FakeAdapter(script()), {
      more: [new FakeAdapter(script(), { name: 'codex' })],
      appBrowser: () => ({ cdpPort: 9333, controlPort, token: 't0k' }),
      terminal: req => {
        request = req;
        config = JSON.parse(readFileSync(req.uiCheck!.mcpConfigPath, 'utf8'));
        return { file: process.execPath, args: [fake.file, req.uiCheck!.mcpConfigPath, req.job.id, 'submit', fake.log, fake.go], env: req.env };
      },
    });
    const id = await createJob(env, { templateId: 'standard-ui', config: { phaseModels: { ui_check: 'codex:gpt-6.3-astra:high' } } });
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate', 45000);
    app.close();
    expect(request).toMatchObject({ provider: 'codex', model: 'gpt-6.3-astra:high', uiCheck: { browser: 'app' } });
    expect(request.env.CODEX_HOME).toMatch(/codex/);
    expect(config.mcpServers.browser).toBeDefined();
  });

  it('a check that sends its job straight to Fix gives up its place, and the phase\'s look finds the job\'s app running (plan 78)', async () => {
    env = await boot();
    const port = await freePort();
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }], browserCheck: { onFail: 'fix' },
      environments: [{ name: 'UAT', browserCheck: 'operator', apps: [{ name: 'admin', command: `node -e "require('http').createServer((q, s) => s.end('admin')).listen(${port}, '127.0.0.1')"`, port }] }] } });
    const fake = fakeCheckSession();
    let fixing = false;
    const checks: string[] = [];
    const adapter = new FakeAdapter(script({
      analysis: () => [{ tool: 'submit_plan', input: { ...plan, acceptanceCriteria: ['b.txt shows', 'b.txt exists'] } }, { endTurn: { usd: 1 } }],
      implementation: (_o, received) => {
        fixing = received.some(m => m.includes('browser check'));
        return [{ write: { path: 'src/b.txt', content: fixing ? 'fixed\n' : 'b\n' } },
          ...(fixing ? [{ tool: 'ask_browser', input: { url: `http://localhost:${port}/`, question: 'What does it say?' } }] : []),
          { tool: 'submit_implementation_report', input: report }, { endTurn: { usd: 1 } }];
      },
    }));
    env.runner(adapter, { terminal: req => {
      if (req.purpose === 'ui_check') checks.push(req.uiCheck!.brief);
      return { file: process.execPath, args: [fake.file, req.uiCheck!.mcpConfigPath, req.job.id,
        req.purpose === 'browser_question' ? `look ${/questionId ([\w-]+)/.exec(req.uiCheck!.brief)![1]} http://localhost:${port}/` : fixing ? 'submit' : 'fail', fake.log, fake.go], env: req.env };
    } });
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    const done = await waitFor(env, id, at('waiting', 'push_gate'), 'push gate', 45000);
    expect(done.job.browserQuestions).toMatchObject([{ status: 'answered', answer: 'admin' }]);
    const types = (await events(env, id)).map(e => e.type);
    expect(types.filter(t => t === 'job.sent_back')).toHaveLength(1);
    expect(types).not.toContain('event.rejected');
    expect(await portInUse(port)).toBe(false);
    // The check after the fix leaves alone what the first one could not reach (plan 79).
    expect(checks).toHaveLength(2);
    expect(checks[0]).not.toContain('no page lists files');
    expect(checks[1]).toContain('- b.txt exists (no page lists files)');
    expect(checks[1]).toContain('Files changed since then: src/b.txt');
  });

  it('a look asked for in the chat starts the job\'s app and stops it after, but one the operator starts meanwhile stays (plan 80)', async () => {
    env = await boot();
    const port = await freePort();
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }],
      environments: [{ name: 'UAT', apps: [{ name: 'admin', command: `node -e "require('http').createServer((q, s) => s.end('admin')).listen(${port}, '127.0.0.1')"`, port }] }] } });
    const fake = fakeCheckSession();
    // Long enough for the reconciling of the page's apps, which runs during a reply, to come by.
    const lookMs = 2500;
    env.runner(new FakeAdapter(script({ discussion: () => [{ tool: 'ask_browser', input: { url: `http://localhost:${port}/`, question: 'What does it say?' } }, { say: 'Looked' }, { endTurn: { usd: 0.1 } }] })), {
      terminal: req => ({ file: process.execPath, args: [fake.file, req.uiCheck!.mcpConfigPath, req.job.id,
        `look ${/questionId ([\w-]+)/.exec(req.uiCheck!.brief)![1]} http://localhost:${port}/ ${lookMs}`, fake.log, fake.go], env: req.env }),
    });
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    const look = async (n: number, during: () => Promise<unknown> = async () => {}) => {
      await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'Look at the new page' });
      await waitFor(env, id, () => fake.starts().length === n, 'the look');
      await during();
      return (await waitFor(env, id, j => j.job.browserQuestions.length === n && ['answered', 'blocked'].includes(j.job.browserQuestions.at(-1)!.status) && !j.job.replying, 'the reply over', 20000)).job;
    };
    expect((await look(1)).browserQuestions.at(-1)).toMatchObject({ status: 'answered', answer: 'admin' });
    expect(await portInUse(port)).toBe(false);

    await look(2, () => env.op('POST', `/jobs/${id}/commands`, { type: 'previewStart', app: 'admin' }));
    const after = await waitFor(env, id, j => j.job.previews.admin?.status === 'ready', 'the app on the page');
    expect(after.job.browserQuestions.at(-1)).toMatchObject({ status: 'answered', answer: 'admin' });
    expect(await portInUse(port)).toBe(true);
    await env.op('POST', `/jobs/${id}/commands`, { type: 'previewStop', app: 'admin' });
    for (const end = Date.now() + 5000; Date.now() < end && await portInUse(port); await new Promise(r => setTimeout(r, 50)));
  });

  it('two jobs whose Chrome check is due run one after the other, and the second says which job it waits for', async () => {
    env = await boot();
    const port = await freePort();
    await operatorEnvironment(env, port);
    const fake = fakeCheckSession();
    env.runner(new FakeAdapter(script()), { terminal: req => ({ file: process.execPath, args: [fake.file, req.uiCheck!.mcpConfigPath, req.job.id, 'wait', fake.log, fake.go], env: req.env }) });
    const first = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, first, 'plan');
    await waitFor(env, first, j => j.job.terminal?.purpose === 'ui_check' && fake.starts()[0]?.jobId === first, 'the first check process to start', 45000);
    const second = await createJob(env, { ticketKey: 'ABC-2', templateId: 'standard-ui' });
    await approveGate(env, second, 'plan');
    const queued = await waitFor(env, second, at('needs_input'), 'the second job to wait', 45000);
    expect(queued.job).toMatchObject({ reason: 'ui_check_by_operator', reasonDetail: 'waiting for the browser check of ABC-1 to finish', uiCheckAutoStart: 'due', previews: {}, terminal: null });
    await new Promise(r => setTimeout(r, 400));
    expect((await env.op('GET', `/jobs/${second}`)).body.job).toMatchObject({ previews: {}, terminal: null });
    expect(fake.starts().map(s => s.jobId)).toEqual([first]);

    writeFileSync(fake.go, '');
    await waitFor(env, first, at('waiting', 'push_gate'), 'the first job\'s push gate', 45000);
    await waitFor(env, second, at('waiting', 'push_gate'), 'the second job\'s push gate', 45000);
    const ran = fake.starts();
    expect(ran.map(s => s.jobId)).toEqual([first, second]);
    expect(ran[1]!.at).toBeGreaterThanOrEqual(ran[0]!.end!);
    expect((await events(env, second)).filter(e => e.type === 'event.rejected')).toEqual([]);
  });

  it('a check session that ends without a result frees the port and says so; Check in Chrome starts the app and the check again', async () => {
    env = await boot();
    const port = await freePort();
    await operatorEnvironment(env, port);
    const fake = fakeCheckSession();
    let sessions = 0;
    env.runner(new FakeAdapter(script()), { terminal: req => ({ file: process.execPath, args: [fake.file, req.uiCheck!.mcpConfigPath, req.job.id, ++sessions === 1 ? 'quit' : 'submit', fake.log, fake.go], env: req.env }) });
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    const stopped = await waitFor(env, id, j => j.job.uiCheckBlocked !== null && j.job.uiCheckBlocked !== undefined, 'the session to end without a result', 45000);
    expect(stopped.job).toMatchObject({ status: 'needs_input', reason: 'ui_check_by_operator', terminal: null, previews: {}, uiCheckBlocked: { reason: 'no_result', detail: 'the check session ended without a result' } });
    for (const end = Date.now() + 5000; Date.now() < end && await portInUse(port); await new Promise(r => setTimeout(r, 20)));
    expect(await portInUse(port)).toBe(false);
    await new Promise(r => setTimeout(r, 300));
    expect(sessions).toBe(1);

    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'attach', purpose: 'ui_check' })).status).toBe(200);
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate', 45000);
    expect(sessions).toBe(2);
    expect((await events(env, id)).filter(e => e.type === 'ui_check.requested')).toHaveLength(1);
  });

  it('the check session names the screenshots it saved; the runner sends those in its folder, and one outside it is listed as missing', async () => {
    env = await boot();
    const port = await freePort();
    await operatorEnvironment(env, port);
    const dir = tempDir('rn-fake-shots-');
    const fakeClaude = join(dir, 'fake-shots.mjs');
    const outside = join(dir, 'outside.jpg');
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    writeFileSync(outside, jpeg);
    // Stands in for claude: saves a screenshot where Claude in Chrome does, under TMPDIR, and names it with one file from elsewhere.
    writeFileSync(fakeClaude, `
      import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
      import { join } from 'node:path';
      const [configPath, jobId, outside] = process.argv.slice(2);
      const server = JSON.parse(readFileSync(configPath, 'utf8')).mcpServers['runner-next'];
      const shots = join(process.env.TMPDIR, 'claude-chrome-screenshots-abc');
      mkdirSync(shots, { recursive: true });
      const saved = join(shots, 'screenshot-1-0.jpg');
      writeFileSync(saved, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 9, 9]));
      const res = await fetch(server.url, { method: 'POST', headers: { ...server.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'job_submit_ui_check', arguments: { jobId, url: 'http://localhost/', source: 'claude-in-chrome',
          criteria: [{ criterion: 'b.txt shows', status: 'passed', observed: 'it shows', screenshots: [saved, outside] }], summary: 'all good' } } }) });
      console.log('submitted', res.status, await res.text());
      await new Promise(r => setTimeout(r, 30000));
    `);
    let request: Json = {};
    const r = env.runner(new FakeAdapter(script()), { terminal: req => { request = req; return { file: process.execPath, args: [fakeClaude, req.uiCheck!.mcpConfigPath, req.job.id, outside], env: req.env }; } });
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate', 45000);
    const shotsDir = join(r.dataDir, 'jobs', id, 'ui-check', 'shots');
    expect(request.env.TMPDIR).toBe(shotsDir);
    expect(request.uiCheck.brief).toMatch(/save_to_disk/);
    expect(request.uiCheck.brief).not.toMatch(/Send no screenshots/);
    const types = (await events(env, id)).map(e => e.type);
    expect(types.slice(types.indexOf('ui_check.submitted'), types.indexOf('ui_check.recorded') + 1)).toEqual(['ui_check.submitted', 'terminal.detached', 'ui_check.recorded']);
    const artifacts = (await env.op('GET', `/jobs/${id}/artifacts`)).body.artifacts as Json[];
    const stored = artifacts.filter(a => a.kind === 'ui_check').at(-1)!;
    const check = JSON.parse((await env.op('GET', `/artifacts/${stored.artifactId}`)).body.content);
    expect(check.criteria[0].screenshots).toMatchObject([{ name: 'screenshot-1-0.jpg' }]);
    expect(check.missingScreenshots).toEqual([outside]);
    const file = await fetch(`${env.server.url}/artifacts/${stored.artifactId}/files/${check.criteria[0].screenshots[0].fileId}`, { headers: { authorization: `Bearer ${env.userToken}` } });
    expect(file.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 9, 9]));
    expect(existsSync(shotsDir)).toBe(false);
  });

  it('a check session that says it is blocked is ended, and the job shows the reason', async () => {
    env = await boot();
    const port = await freePort();
    await operatorEnvironment(env, port);
    const fake = fakeCheckSession();
    env.runner(new FakeAdapter(script()), { terminal: req => ({ file: process.execPath, args: [fake.file, req.uiCheck!.mcpConfigPath, req.job.id, 'blocked', fake.log, fake.go], env: req.env }) });
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    const stopped = await waitFor(env, id, j => !!j.job.uiCheckBlocked, 'the session to say it is blocked', 45000);
    expect(stopped.job).toMatchObject({ status: 'needs_input', terminal: null, previews: {}, uiCheckBlocked: { reason: 'chrome_not_connected', detail: 'No browsers are connected' } });
    for (const end = Date.now() + 5000; Date.now() < end && await portInUse(port); await new Promise(r => setTimeout(r, 20)));
    expect(await portInUse(port)).toBe(false);
    expect((await events(env, id)).filter(e => e.type === 'ui_check.blocked')).toHaveLength(1);
  });

  it('a check session that writes nothing for the stall time is ended', async () => {
    env = await boot();
    const port = await freePort();
    await operatorEnvironment(env, port);
    const fake = fakeCheckSession();
    env.runner(new FakeAdapter(script()), { stallMinutes: 0.01, terminal: req => ({ file: process.execPath, args: [fake.file, req.uiCheck!.mcpConfigPath, req.job.id, 'silent', fake.log, fake.go], env: req.env }) });
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    const stopped = await waitFor(env, id, j => !!j.job.uiCheckBlocked, 'the idle session to be ended', 45000);
    expect(stopped.job).toMatchObject({ terminal: null, uiCheckBlocked: { reason: 'no_result', detail: 'the check session wrote nothing for 0.01 minutes' } });
  });

  it('an app whose port another program holds stops the check with the reason, and nothing of the runner\'s is left running', async () => {
    env = await boot();
    const outside = createServer((_q, s) => s.end('other'));
    const port = await new Promise<number>(resolve => outside.listen(0, '127.0.0.1', () => resolve((outside.address() as { port: number }).port)));
    stops.push(() => new Promise<void>(resolve => outside.close(() => resolve())));
    await operatorEnvironment(env, port);
    let sessions = 0;
    env.runner(new FakeAdapter(script()), { terminal: () => { sessions++; return { file: testShell(), args: ['-c', 'exit 0'], env: shellEnv() }; } });
    const id = await createJob(env, { templateId: 'standard-ui' });
    await approveGate(env, id, 'plan');
    const stopped = await waitFor(env, id, j => !!j.job.uiCheckBlocked, 'the check to stop', 45000);
    expect(stopped.job).toMatchObject({ status: 'needs_input', reason: 'ui_check_by_operator', terminal: null, previews: {}, uiCheckBlocked: { reason: 'port_in_use' } });
    expect(stopped.job.uiCheckBlocked.detail).toContain(`port ${port} is in use`);
    expect(sessions).toBe(0);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('other');
  });

  it('a standard-ui job on a repo with no preview stops at preflight', async () => {
    env = await boot();
    env.runner(new FakeAdapter(script()));
    const id = await createJob(env, { templateId: 'standard-ui' });
    await waitFor(env, id, at('needs_input'), 'preflight failure');
    expect((await events(env, id)).find(e => e.type === 'preflight.failed')).toMatchObject({ check: 'ui_check_preview' });
  });

  it('the operator starts a preview of the job at a gate, opens it, stops it, and a phase start stops it too', async () => {
    env = await boot();
    const port = await new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });
    const command = `node -e "require('http').createServer((q, s) => s.end('job app ' + require('fs').existsSync('src/b.txt'))).listen(${port}, '127.0.0.1')"`;
    env.runner(new FakeAdapter(script()));
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    // Added after the runner claimed the job: the preview still starts.
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }], environments: [{ name: 'Local', apps: [{ name: 'app', command, port, path: '/en/requests' }] }] } });
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'previewStart' })).status).toBe(200);
    const ready = await waitFor(env, id, j => j.job.previews.app?.status === 'ready', 'preview ready');
    expect(ready.job.previews.app.url).toBe(`http://localhost:${port}/en/requests`);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('job app true');
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'previewStop' })).status).toBe(200);
    for (const end = Date.now() + 5000; Date.now() < end && await portInUse(port); await new Promise(r => setTimeout(r, 50)));
    expect(await portInUse(port)).toBe(false);
    await env.op('POST', `/jobs/${id}/commands`, { type: 'previewStart' });
    await waitFor(env, id, j => j.job.previews.app?.status === 'ready', 'preview ready again');
    await approveGate(env, id, 'push_gate');
    await waitFor(env, id, pushed, 'pushed');
    for (const end = Date.now() + 5000; Date.now() < end && await portInUse(port); await new Promise(r => setTimeout(r, 50)));
    expect(await portInUse(port)).toBe(false);
  });

  it('switching the job to another environment restarts its preview with that environment\'s command', async () => {
    env = await boot();
    const free = () => new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });
    const [uat, dev] = [await free(), await free()];
    const app = (port: number, name: string) => `node -e "require('http').createServer((q, s) => s.end('${name}')).listen(${port}, '127.0.0.1')"`;
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }],
      environments: [{ name: 'UAT', apps: [{ name: 'app', command: app(uat, 'uat'), port: uat }] }, { name: 'Dev', apps: [{ name: 'app', command: app(dev, 'dev'), port: dev }] }], defaultEnvironment: 'UAT' } });
    env.runner(new FakeAdapter(script()));
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'previewStart' });
    await waitFor(env, id, j => j.job.previews.app?.url === `http://localhost:${uat}/`, 'UAT preview');
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'configure', config: { environment: 'Dev' } })).status).toBe(200);
    await waitFor(env, id, j => j.job.previews.app?.url === `http://localhost:${dev}/`, 'Dev preview');
    expect(await (await fetch(`http://127.0.0.1:${dev}/`)).text()).toBe('dev');
    for (const end = Date.now() + 5000; Date.now() < end && await portInUse(uat); await new Promise(r => setTimeout(r, 50)));
    expect(await portInUse(uat)).toBe(false);
    await env.op('POST', `/jobs/${id}/commands`, { type: 'previewStop' });
  });

  it('Check UI with Claude: a session with a job token submits the check and the token dies with the session', async () => {
    env = await boot();
    const port = await new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }],
      environments: [{ name: 'Local', apps: [{ name: 'app', command: `node -e "require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')"`, port }] }] } });
    const dir = tempDir('rn-fake-claude-');
    const fakeClaude = join(dir, 'fake-ui-check.mjs');
    // Stands in for claude: reads its MCP config, submits a check with the job token, exits.
    writeFileSync(fakeClaude, `
      import { readFileSync, writeFileSync } from 'node:fs';
      const [configPath, jobId, out] = process.argv.slice(2);
      const server = JSON.parse(readFileSync(configPath, 'utf8')).mcpServers['runner-next'];
      writeFileSync(out, JSON.stringify({ token: server.headers.Authorization, env: { email: process.env.PREVIEW_LOGIN_EMAIL ?? null }, cwd: process.cwd() }));
      const res = await fetch(server.url, { method: 'POST', headers: { ...server.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'job_submit_ui_check', arguments: { jobId, url: 'http://localhost/', source: 'claude-in-chrome',
          criteria: [{ criterion: 'b.txt shows', status: 'passed', observed: 'it shows' }], summary: 'all good' } } }) });
      console.log('submitted', res.status);
    `);
    const seen = join(dir, 'seen.json');
    let request: Json = {};
    const r = env.runner(new FakeAdapter(script()), {
      terminal: req => { request = req; return { file: process.execPath, args: [fakeClaude, req.uiCheck!.mcpConfigPath, req.job.id, seen], env: req.env }; },
    });
    r.deps.env = { PATH: process.env.PATH, PREVIEW_LOGIN_EMAIL: 'tester@example.test', PREVIEW_LOGIN_PASSWORD: 'not-a-real-password' };
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'previewStart' });
    await waitFor(env, id, j => j.job.previews.app?.status === 'ready', 'preview');
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'attach', purpose: 'ui_check' })).status).toBe(200);
    await waitFor(env, id, j => j.job.terminal === null, 'the session to finish', 45000);
    expect(request).toMatchObject({ purpose: 'ui_check', cwd: join(r.dataDir, 'ui-check-workspace') });
    expect(request.uiCheck.brief).toContain(`running at http://localhost:${port}/`);
    const got = JSON.parse(readFileSync(seen, 'utf8'));
    expect(got.env.email).toBe('tester@example.test');
    // The record lets the session go; the runner ends it and clears up a moment after.
    for (let i = 0; i < 100 && existsSync(request.uiCheck.mcpConfigPath); i++) await new Promise(res => setTimeout(res, 50));
    expect(existsSync(request.uiCheck.mcpConfigPath)).toBe(false);
    const evs = await events(env, id);
    expect(evs.find(e => e.type === 'ui_check.recorded')).toMatchObject({ passed: 1, failed: 0 });
    const again = await fetch(`${env.server.url}/mcp`, { method: 'POST', headers: { authorization: got.token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect(again.status).toBe(401);
    expect((await env.op('GET', `/jobs/${id}`)).body.job).toMatchObject({ status: 'waiting', gate: 'push_gate' });
  });

  it('a runner that replaces another does not restart its preview or UI check, and reports both stopped', async () => {
    env = await boot();
    const port = await new Promise<number>(resolve => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as { port: number }).port; srv.close(() => resolve(p)); }); });
    await env.op('PUT', '/repos/repo-1', { profile: { path: env.repo, verify: [{ name: 'test', command: 'test -f src/b.txt' }],
      environments: [{ name: 'Local', apps: [{ name: 'app', command: `node -e "require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')"`, port }] }] } });
    let sessions = 0;
    const first = env.runner(new FakeAdapter(script()), { terminal: () => { sessions++; return { file: testShell(), args: ['-c', 'sleep 30'], env: shellEnv() }; } });
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'previewStart' });
    await waitFor(env, id, j => j.job.previews.app?.status === 'ready', 'preview');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'attach', purpose: 'ui_check' });
    for (const end = Date.now() + 5000; Date.now() < end && sessions === 0; await new Promise(r => setTimeout(r, 20)));
    expect(sessions).toBe(1);
    await first.stop();
    env.advance(120_000);
    await env.server.sweepNow();
    env.runner(new FakeAdapter(script()), { dataDir: first.dataDir, terminal: () => { sessions++; return { file: testShell(), args: ['-c', 'sleep 30'], env: shellEnv() }; } });
    const j = await waitFor(env, id, x => x.job.terminal === null && x.job.previews.app?.status === 'failed', 'both reported stopped');
    expect(j.job.previews.app.detail).toMatch(/the runner restarted/);
    await new Promise(r => setTimeout(r, 300));
    expect(sessions).toBe(1);
  });

  it('delivers a mid-implementation message into the same session', async () => {
    env = await boot();
    const adapter = new FakeAdapter(script({
      implementation: (_o, received) => received.length === 1
        ? [{ say: 'starting' }, { waitForMessage: true }, { write: { path: 'src/b.txt', content: 'b\n' } }, { tool: 'submit_implementation_report', input: report }]
        : [],
    }));
    env.runner(adapter);
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('running', 'implementation'), 'implementation running');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'use the existing hook' });
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    const impl = adapter.sessions.find(s => s.opts.access === 'write')!;
    expect(impl.received).toContain('use the existing hook');
    expect((await events(env, id)).filter(e => e.type === 'message.delivered')).toHaveLength(1);
  });

  it('verification failure returns to implementation with the failure in the prompt, and the same failure twice blocks the job', async () => {
    env = await boot('echo "expected b.txt to say hello"; exit 1');
    const adapter = new FakeAdapter(script());
    env.runner(adapter);
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    const blocked = await waitFor(env, id, at('needs_input'), 'needs_input');
    expect(blocked.job.reason).toBe('repeated_failure');
    const prompts = adapter.sessions.filter(s => s.opts.access === 'write').flatMap(s => s.received);
    expect(prompts.some(p => p.includes('Verification failed') && p.includes('expected b.txt to say hello'))).toBe(true);
    const types = (await events(env, id)).filter(e => e.type === 'phase.failed').map(e => e.phaseId);
    expect(types).toEqual(['verification', 'verification']);
  });

  it('review request_changes returns to implementation with the findings', async () => {
    env = await boot();
    let reviews = 0;
    const adapter = new FakeAdapter(script({
      review: (_o, received) => received.length > 1 ? [] : ++reviews === 1
        ? [{ tool: 'submit_review', input: { verdict: 'request_changes', findings: [{ severity: 'high', file: 'src/b.txt', line: 1, message: 'MISSING NEWLINE HANDLING' }] } }]
        : [approve],
    }));
    env.runner(adapter);
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    const failed = (await events(env, id)).filter(e => e.type === 'phase.failed');
    expect(failed).toEqual([expect.objectContaining({ phaseId: 'review', reason: 'changes_requested' })]);
    const prompts = adapter.sessions.filter(s => s.opts.access === 'write').flatMap(s => s.received);
    expect(prompts.some(p => p.includes('Review requested changes') && p.includes('MISSING NEWLINE HANDLING'))).toBe(true);
  });

  it('an unexpected runner error stops the job with the error shown, instead of leaving it stuck', async () => {
    env = await boot();
    const client = new ControlPlaneClient({ controlPlaneUrl: env.server.url, token: env.runnerToken } as RunnerConfig);
    client.librarySkills = async () => { throw new Error('library exploded'); };
    env.runner(new FakeAdapter(script()), { client });
    const id = await createJob(env);
    // The faulted claim (generation 1) is released; the runner may then claim the waiting job again, as it does any job
    // that needs the operator, so the lease is either gone or newer.
    const released = (x: Json) => at('needs_input')(x) && (x.lease === null || x.lease.generation > 1);
    const j = await waitFor(env, id, released, 'needs_input with the faulted claim released');
    expect(j.job.reason).toBe('preflight_failed');
    expect((await events(env, id)).find(e => e.type === 'preflight.failed')).toMatchObject({ check: 'runner_error', output: 'library exploded' });
  });

  it('failed preflight blocks the job with the failing check and spends nothing', async () => {
    env = await boot('true', [{ name: 'dotnet', command: 'echo "6.0.100"; exit 0' }, { name: 'missing-tool', command: 'definitely-not-installed-xyz --version' }]);
    const adapter = new FakeAdapter(script());
    env.runner(adapter);
    const id = await createJob(env);
    const j = await waitFor(env, id, at('needs_input'), 'needs_input');
    expect(j.job.reason).toBe('preflight_failed');
    expect(j.job.spentUsd).toBe(0);
    const failed = (await events(env, id)).find(e => e.type === 'preflight.failed')!;
    expect(failed.check).toBe('missing-tool');
    expect(adapter.sessions).toHaveLength(0);
  });

  it('a reviewer provider this runner lacks stops the job at preflight with a named check', async () => {
    env = await boot();
    const adapter = new FakeAdapter(script());
    env.runner(adapter);
    const id = await createJob(env, { config: { reviewProvider: 'codex' } });
    const j = await waitFor(env, id, at('needs_input'), 'needs_input');
    expect(j.job.reason).toBe('preflight_failed');
    expect((await events(env, id)).find(e => e.type === 'preflight.failed')).toMatchObject({ check: 'provider:codex', output: expect.stringContaining('not installed on this runner') });
    expect(adapter.sessions).toHaveLength(0);
  });

  it('switching the reviewer to one this runner lacks stops the job before review', async () => {
    env = await boot();
    const adapter = new FakeAdapter(script());
    env.runner(adapter);
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('running', 'implementation'), 'implementation');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'configure', config: { reviewProvider: 'codex' } });
    const j = await waitFor(env, id, at('needs_input'), 'needs_input before review');
    expect(j.job.phase).toBe('review');
    expect(adapter.sessions.some(s => phaseOf(s.opts) === 'review')).toBe(false);
  });

  it('a domain allowed while a job waits reaches its next turn and its next phase, not the phase that already ran', async () => {
    env = await boot();
    await env.op('POST', '/settings/allowed-domains', { host: 'registry.npmjs.org', repoId: 'repo-1' });
    const adapter = new FakeAdapter(script());
    env.runner(adapter);
    const id = await createJob(env);
    await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
    expect(adapter.sessions.map(s => s.opts.allowedDomains)).toEqual([['registry.npmjs.org']]);

    expect((await env.op('POST', '/settings/allowed-domains', { host: 'learn.microsoft.com' })).status).toBe(201);
    // The chat at the plan gate would reuse the analysis session; the changed list starts it again, resumed.
    await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'can you read the docs now?' });
    await waitFor(env, id, j => adapter.sessions.length === 2 && !j.job.replying, 'the reply in a session with the new list');
    expect(adapter.sessions[1]!.opts).toMatchObject({ allowedDomains: ['learn.microsoft.com', 'registry.npmjs.org'], resumeSessionId: 'fake-session-1' });

    expect((await env.op('DELETE', '/settings/allowed-domains', { host: 'registry.npmjs.org', repoId: 'repo-1' })).status).toBe(200);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    const lists = (phase: string) => adapter.sessions.filter(s => phaseOf(s.opts) === phase).map(s => s.opts.allowedDomains);
    expect(lists('analysis')).toEqual([['registry.npmjs.org']]);
    expect(lists('implementation')).toEqual([['learn.microsoft.com']]);
    expect(lists('review')).toEqual([['learn.microsoft.com']]);
  });

  it('an agent asks for a site; the operator allows it for the repo and the phase goes on with it, in the same run', async () => {
    env = await boot();
    const adapter = new FakeAdapter(script({
      analysis: (o, received) => o.resumeSessionId
        ? (received.length === 1 ? [{ tool: 'submit_plan', input: plan }, { endTurn: { usd: 0.1 } }] : [])
        : (received.length === 1 ? [{ tool: 'request_domain', input: { host: 'docs.example.com', why: 'the ticket links to the API spec there' } }, { endTurn: { usd: 0.1 } }] : []),
    }));
    env.runner(adapter);
    const id = await createJob(env);
    await waitFor(env, id, j => j.job?.status === 'needs_input' && j.job.reason === 'question', 'the domain question');
    const question = (await events(env, id)).find(e => e.type === 'question.asked')!;
    expect(question).toMatchObject({ domain: { host: 'docs.example.com' }, options: ['Allow for all repos', 'Allow for this repo', 'Not allowed'] });

    expect((await env.op('POST', '/settings/allowed-domains', { host: 'docs.example.com', repoId: 'repo-1' })).status).toBe(201);
    await env.op('POST', `/jobs/${id}/commands`, { type: 'answer', questionId: question.questionId, answer: 'Allow for this repo' });
    await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
    const analysis = adapter.sessions.filter(s => phaseOf(s.opts) === 'analysis');
    expect(analysis.map(s => s.opts.allowedDomains)).toEqual([[], ['docs.example.com']]);
    expect(analysis[1]!.opts.resumeSessionId).toBe('fake-session-1');
  });

  it('a Codex whose start check lets the other host through runs with the network off, and the runner says why', async () => {
    env = await boot();
    await env.op('POST', '/settings/allowed-domains', { host: 'registry.npmjs.org' });
    const reason = 'Codex reached a host that is not on the list, so its network proxy does not hold commands to the allowed domains';
    const codex = new FakeAdapter(script(), { name: 'codex', networkCheck: { ok: false, reason } });
    const claude = new FakeAdapter(script());
    env.runner(claude, { more: [codex] });
    const id = await createJob(env, { config: { provider: 'codex', model: 'gpt-6.1-sol', phaseModels: { review: 'claude:opus' } } });
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
    expect(codex.sessions.map(s => [phaseOf(s.opts), s.opts.allowedDomains])).toEqual([['analysis', []], ['implementation', []]]);
    expect(claude.sessions.map(s => [phaseOf(s.opts), s.opts.allowedDomains])).toEqual([['review', ['registry.npmjs.org']]]);
    const runner = (await env.op('GET', '/runners')).body.runners[0];
    expect(runner.agents.codex).toEqual({ signedIn: true, detail: 'Signed in', network: { ok: false, detail: reason } });
    expect(runner.agents.claude).toEqual({ signedIn: true, detail: 'Signed in' });
  });

  it('a Codex whose start check passes gets the job\'s allowed domains', async () => {
    env = await boot();
    await env.op('POST', '/settings/allowed-domains', { host: 'registry.npmjs.org' });
    const codex = new FakeAdapter(script(), { name: 'codex', networkCheck: { ok: true } });
    env.runner(codex);
    const id = await createJob(env, { config: { provider: 'codex', model: 'gpt-6.1-sol' } });
    await waitFor(env, id, at('waiting', 'plan'), 'plan gate');
    expect(codex.sessions[0]!.opts.allowedDomains).toEqual(['registry.npmjs.org']);
    expect((await env.op('GET', '/runners')).body.runners[0].agents.codex.network).toEqual({ ok: true, detail: '' });
  });

  it('chatting at the plan gate produces plan revision 2 and the old approval subject is rejected', async () => {
    env = await boot();
    const adapter = new FakeAdapter(script({
      discussion: () => [{ say: 'revising' }, { tool: 'submit_plan', input: { ...plan, summary: 'Add b.txt with a trailing newline' } }],
    }));
    env.runner(adapter);
    const id = await createJob(env);
    await waitFor(env, id, j => j.gateSubject === 'plan@1', 'plan@1');
    await env.op('POST', `/jobs/${id}/commands`, { type: 'message', body: 'make sure the file ends with a newline' });
    // The revision lands before the turn ends; until then any approval is refused as agent_replying.
    await waitFor(env, id, j => j.gateSubject === 'plan@2' && !j.job.replying, 'plan@2 with the reply over');
    const stale = await env.op('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1' });
    expect(stale.body.code).toBe('stale_subject');
    expect(adapter.sessions[0]!.received.some(m => m.includes('make sure the file ends with a newline'))).toBe(true);
    // The agent's reply in the discussion turn is part of the conversation the operator reads.
    let activity: Json[] = [];
    for (let i = 0; i < 40 && !activity.some(x => x.kind === 'text' && (x.payload as Json).text === 'revising'); i++) {
      activity = (await env.op('GET', `/jobs/${id}/activity`)).body.items as Json[];
      await new Promise(r => setTimeout(r, 100));
    }
    expect(activity.some(i => i.kind === 'text' && (i.payload as Json).text === 'revising')).toBe(true);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('waiting', 'push_gate'), 'push gate');
  });

  it('a killed runner is replaced: new generation, old phase run superseded, session resumed by id, one writer', async () => {
    env = await boot();
    const a = new FakeAdapter(script({ implementation: () => [{ say: 'working slowly' }, { waitForMessage: true }] }));
    let dead = false;
    const realFetch = globalThis.fetch;
    const dyingFetch: typeof fetch = (...args) => dead ? Promise.reject(new Error('process killed')) : realFetch(...args);
    const runnerA = env.runner(a, { client: new ControlPlaneClient({ controlPlaneUrl: env.server.url, token: env.runnerToken }, dyingFetch) });
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    const bound = await waitFor(env, id, j => j.phaseRuns?.some((p: Json) => p.phaseId === 'implementation' && p.sessionId), 'implementation session bound');
    const sessionA = bound.phaseRuns.find((p: Json) => p.phaseId === 'implementation').sessionId;
    dead = true;
    await runnerA.stop();
    expect(a.sessions.every(s => s.closed)).toBe(true);

    env.advance(91_000);
    expect(env.server.sweepNow()).toBe(1);
    const b = new FakeAdapter(script());
    env.runner(b, { dataDir: runnerA.dataDir });
    const j = await waitFor(env, id, at('waiting', 'push_gate'), 'push gate after takeover');
    expect(j.lease.generation).toBe(2);
    expect(j.phaseRuns.filter((p: Json) => p.phaseId === 'implementation').map((p: Json) => p.state)).toEqual(['superseded', 'succeeded']);
    expect(b.sessions[0]!.opts.resumeSessionId).toBe(sessionA);
    expect(existsSync(join(runnerA.dataDir, 'jobs', id, 'lock'))).toBe(true);
  });

  it('rewind to analysis during implementation aborts the phase and restarts analysis', async () => {
    env = await boot();
    const adapter = new FakeAdapter(script({ implementation: () => [{ write: { path: 'src/half.txt', content: 'x' } }, { waitForMessage: true }] }));
    const r = env.runner(adapter);
    const id = await createJob(env);
    await approveGate(env, id, 'plan');
    await waitFor(env, id, at('running', 'implementation'), 'implementation running');
    await new Promise(res => setTimeout(res, 50));
    const rw = await env.op('POST', `/jobs/${id}/commands`, { type: 'rewind', toPhase: 'analysis', worktree: 'reset' });
    expect(rw.status).toBe(200);
    const j = await waitFor(env, id, jj => jj.job.status === 'waiting' && jj.job.planRevision === 2, 'new plan');
    expect(j.job.approvedPlanRevision).toBeNull();
    expect(j.phaseRuns.map((p: Json) => `${p.phaseId}:${p.state}`)).toEqual(['analysis:succeeded', 'implementation:superseded', 'analysis:succeeded']);
    expect(existsSync(join(r.dataDir, 'jobs', id, 'worktree', 'src/half.txt'))).toBe(false);
    expect(adapter.sessions.some(s => s.interrupted > 0)).toBe(true);
  });
});

describe('asking back about a question (plan 75)', () => {
  const ask = (more: Json = {}): FakeStep => ({ tool: 'ask_operator', input: { question: 'Hide or show?', options: ['Hide', 'Show'], ...more } });
  const submitPlan: FakeStep = { tool: 'submit_plan', input: plan };
  const open = (not: string | null) => (j: Json) => j.job?.pendingQuestionId && j.job.pendingQuestionId !== not && j.job.askedBack === null;

  it('the agent explains, asks again, and goes on with the answer', async () => {
    env = await boot();
    env.runner(new FakeAdapter(script({ analysis: () => [ask(), ask({ reply: 'They can still be edited.' }), submitPlan] })));
    const id = await createJob(env);
    const first = (await waitFor(env, id, open(null), 'the question')).job.pendingQuestionId;
    expect((await env.op('POST', `/jobs/${id}/commands`, { type: 'askBack', questionId: first, body: 'What happens to them now?' })).status).toBe(200);
    const second = (await waitFor(env, id, open(first), 'the reply')).job.pendingQuestionId;
    expect((await events(env, id)).find(e => e.questionId === second)).toMatchObject({ type: 'question.asked', follows: first, reply: 'They can still be edited.' });
    await env.op('POST', `/jobs/${id}/commands`, { type: 'answer', questionId: second, answer: 'Hide' });
    await waitFor(env, id, at('waiting', 'plan'), 'the plan approval');
  });

  it('after the runner restarted the reply comes in the chat, and the question can still be answered', async () => {
    env = await boot();
    const first = env.runner(new FakeAdapter(script({ analysis: () => [ask(), submitPlan] })));
    const id = await createJob(env);
    const question = (await waitFor(env, id, open(null), 'the question')).job.pendingQuestionId;
    await first.stop();
    env.runner(new FakeAdapter(script({ analysis: () => [submitPlan], discussion: () => [{ say: 'They can still be edited.' }] })), { dataDir: first.dataDir });
    await env.op('POST', `/jobs/${id}/commands`, { type: 'askBack', questionId: question, body: 'What happens to them now?' });
    for (let i = 0; i < 500 && !(await events(env, id)).some(e => e.type === 'turn.ended'); i++) await new Promise(r => setTimeout(r, 20));
    expect((await events(env, id)).map(e => e.type)).toContain('turn.ended');
    expect((await env.op('GET', `/jobs/${id}`)).body.job).toMatchObject({ status: 'needs_input', pendingQuestionId: question, askedBack: null });
    await env.op('POST', `/jobs/${id}/commands`, { type: 'answer', questionId: question, answer: 'Hide' });
    await waitFor(env, id, at('waiting', 'plan'), 'the plan approval');
  });
});
