import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseMcpServer, replay, reduce, type JobState } from '@runner-next/core';
import { FakeAdapter } from '@runner-next/providers';
import { answerFromRecord, type AgentPhaseDeps } from '../src/agent-phase.js';
import { FakeClient, profile } from './fakes.js';
import { completedRun, ev, upTo, user } from '../../core/test/fixtures.js';

const art = (content: unknown) => ({ artifactId: 'a', revision: 1, seq: 1, content: typeof content === 'string' ? content : JSON.stringify(content) });
const changes = { base: 'base', head: 'abc', additions: 1, deletions: 0, truncated: false, files: [{ path: 'src/b.txt', status: 'added', additions: 1, deletions: 0, binary: false, truncated: false, patch: '@@ -0,0 +1 @@\n+b\n' }] };

function setup(job: JobState) {
  const client = new FakeClient(job);
  client.artifacts.plan = art({ summary: 'Add b.txt', steps: [] });
  client.artifacts.implementation_report = art({ steps: [{ title: 'Create src/b.txt', status: 'done', note: '' }] });
  client.artifacts.review = art({ verdict: 'approve', findings: [] });
  client.artifacts.verification = art({ status: 'pass', checks: [] });
  client.artifacts.diff = art(changes);
  const seen: { cwd?: string; files?: string[]; diff?: string } = {};
  const adapter = new FakeAdapter(o => {
    seen.cwd = o.cwd;
    seen.files = readdirSync(o.cwd).sort();
    seen.diff = existsSync(join(o.cwd, 'changes.diff')) ? readFileSync(join(o.cwd, 'changes.diff'), 'utf8') : undefined;
    return [{ say: 'Because the grid needs a wrapper' }, { endTurn: { usd: 0.1 } }];
  });
  const sessions = new Map();
  const deps: AgentPhaseDeps = { client: client.asClient(), adapter, pollMs: 5, sessions, dataDir: '/data/runner', allowApiKey: false, skills: new Map() };
  return { client, adapter, deps, seen, sessions };
}

describe('a question after the job ended is answered from the record', () => {
  it('writes the plan, report, review, evidence and diff to a temporary folder, runs one read-only turn there in a fresh session, and removes the folder', async () => {
    const { client, adapter, deps, seen, sessions } = setup(replay(completedRun()));
    client.queue('Why a div here?', 'm1');
    await answerFromRecord(deps, { job: client.job, generation: 1, allowedDomains: [], profile, model: 'opus', messages: client.messages });

    expect(seen.files).toEqual(['changes.diff', 'implementation-report.json', 'plan.json', 'review.json', 'verification.json']);
    expect(seen.diff).toContain('src/b.txt');
    expect(seen.diff).toContain('+b');
    expect(seen.cwd).not.toContain('/data/runner');
    expect(seen.cwd).not.toContain(profile.path);
    expect(existsSync(seen.cwd!)).toBe(false);
    expect(existsSync(join(seen.cwd!, '..'))).toBe(false);

    const session = adapter.sessions[0]!;
    expect(session.opts).toMatchObject({ access: 'read', writablePaths: [], resumeSessionId: null, model: 'opus' });
    expect(session.opts.systemPrompt).toContain('The job is finished: it is done');
    expect(session.opts.systemPrompt).toContain('Nothing in the code can be changed');
    expect(session.opts.systemPrompt).toContain('plan.json');
    expect(session.received[0]).toBe('The operator says:\n\nWhy a div here?');
    expect(session.closed).toBe(true);
    expect(sessions.size).toBe(0);
    expect(client.types()).toEqual(['turn.started', 'message.delivered', 'cost.recorded', 'turn.ended']);
    expect(JSON.stringify(client.activityBatches.flat())).toContain('Because the grid needs a wrapper');
  });

  it('the chat after the job ended gets the connectors chosen for Chat; a missing variable is said in the chat (plan 63)', async () => {
    const jira = parseMcpServer('jira', { transport: 'http', url: 'https://jira.example.com/mcp', headers: { Authorization: 'Basic ${JIRA_AUTH}' }, env: ['JIRA_AUTH'], phases: ['discussion'], access: 'write', providers: ['claude'], enabled: true });
    const review = parseMcpServer('reviewer', { transport: 'http', url: 'https://reviewer.example.com/mcp', phases: ['review'], providers: ['claude'], enabled: true });
    const { client, adapter, deps } = setup(replay(completedRun()));
    deps.mcp = { servers: [jira, review], env: { JIRA_AUTH: 'abc' }, secrets: { get: async () => null }, runner: 'my-mac' };
    client.queue('Move ABC-2 to Done', 'm1');
    await answerFromRecord(deps, { job: client.job, generation: 1, allowedDomains: [], profile, model: 'opus', messages: client.messages });
    expect(adapter.sessions[0]!.opts.mcpServers).toEqual([{ name: 'jira', url: 'https://jira.example.com/mcp', headers: { Authorization: 'Basic abc' } }]);
    expect(adapter.sessions[0]!.opts.systemPrompt).toContain('Connected services, used through their tools: jira (may change things).');

    const second = setup(replay(completedRun()));
    second.deps.mcp = { servers: [jira], env: {}, secrets: { get: async () => null }, runner: 'my-mac' };
    second.client.queue('Move ABC-2 to Done', 'm1');
    await answerFromRecord(second.deps, { job: second.client.job, generation: 1, allowedDomains: [], profile, model: 'opus', messages: second.client.messages });
    expect(second.adapter.sessions).toHaveLength(0);
    expect(second.client.types()).toEqual(['turn.started', 'message.delivered', 'turn.ended']);
    expect(JSON.stringify(second.client.activityBatches.flat())).toContain('JIRA_AUTH (for jira) is not set on runner my-mac');
  });

  it('a cancelled job with only a plan is answered from what there is', async () => {
    const cancelled = reduce(replay(upTo(5)), ev({ type: 'job.cancelled' }, { actor: user }));
    const { client, adapter, deps, seen } = setup(cancelled);
    client.artifacts = { plan: client.artifacts.plan! };
    client.queue('What did the plan say?', 'm1');
    await answerFromRecord(deps, { job: client.job, generation: 1, allowedDomains: [], profile, model: 'opus', messages: client.messages });
    expect(seen.files).toEqual(['plan.json']);
    expect(adapter.sessions[0]!.opts.systemPrompt).toContain('it was cancelled');
    expect(client.types()).toEqual(['turn.started', 'message.delivered', 'cost.recorded', 'turn.ended']);
  });
});
