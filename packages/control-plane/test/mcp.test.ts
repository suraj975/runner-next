import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { JobId, PhaseRunId } from '@runner-next/core';
import { JOB, standardRun } from '../../core/test/fixtures.js';
import { testServer, type TestServer } from './helpers.js';
import { RepoStore } from '../src/repos.js';

let s: TestServer;
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await s?.app.close();
});

async function connect(token: string): Promise<Client> {
  const url = await s.app.listen({ port: 0, host: '127.0.0.1' }).catch(() => `http://127.0.0.1:${(s.app.server.address() as { port: number }).port}`);
  const client = new Client({ name: 'test-bot', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  clients.push(client);
  return client;
}

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };
async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await c.callTool({ name, arguments: args }) as ToolResult;
  const text = r.content.map(x => x.text).join('');
  return { isError: r.isError === true, text, json: r.isError ? null : JSON.parse(text) };
}

function toPlanGate(id: JobId) {
  const claim = s.dispatcher.claimNext('runner-1', ['repo-1'])!;
  const actor = { kind: 'runner' as const, id: 'runner-1' };
  s.dispatcher.runner(id, { type: 'report', generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] }, actor);
  s.dispatcher.runner(id, { type: 'startPhase', generation: claim.generation, phaseId: 'analysis', phaseRunId: 'p1' as PhaseRunId }, actor);
  s.dispatcher.runner(id, { type: 'report', generation: claim.generation, phaseRunId: 'p1' as PhaseRunId, events: [
    { type: 'phase.output_submitted', output: 'plan', content: JSON.stringify({ summary: 'Add a greeting', steps: [] }) }, { type: 'phase.succeeded', phaseId: 'analysis' }] }, actor);
}

describe('MCP server', () => {
  it('lists exactly the job-control tools', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    const { tools } = await c.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(['allowed_domain_add', 'allowed_domain_list', 'allowed_domain_remove', 'attention_list', 'job_activity', 'job_add_ticket', 'job_answer_browser_question', 'job_approve', 'job_artifact', 'job_browser_question_blocked', 'job_cancel', 'job_command', 'job_comment_add', 'job_comments', 'job_create', 'job_edit_plan', 'job_get', 'job_list', 'job_pause', 'job_reject', 'job_resume', 'job_submit_ui_check', 'job_ui_check_blocked', 'job_upload', 'job_wait', 'lesson_drop', 'lesson_keep', 'lesson_list', 'mcp_server_list', 'mcp_server_save', 'models_list', 'repo_create', 'repo_list', 'runner_secret_list', 'session_create', 'session_get', 'session_list', 'session_send', 'session_stop', 'session_wait', 'skill_guide', 'skill_save', 'skill_template_save', 'skill_templates_list']);
    for (const t of tools) expect(t.description!.length).toBeGreaterThan(20);
  });

  it('job_upload stores a file that job_command sends with a message', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    const id = (await call(c, 'job_create', { ticketKey: 'BOT-1', repoId: 'repo-1', ticketText: 'Add a greeting' })).json.job.id as JobId;
    const up = await call(c, 'job_upload', { jobId: id, name: 'notes.md', dataBase64: Buffer.from('# what I saw').toString('base64') });
    expect(up.json.upload).toMatchObject({ name: 'notes.md', kind: 'text' });
    expect((await call(c, 'job_upload', { jobId: id, name: 'x.png', dataBase64: Buffer.from('nope').toString('base64') })).text).toMatch(/^attachment_type/);
    expect((await call(c, 'job_command', { jobId: id, command: { type: 'message', body: '', attachmentIds: [up.json.upload.id] } })).isError).toBe(false);
    expect(s.store.queuedMessages(id)[0]!.attachments).toEqual([up.json.upload]);
  });

  it('job_create starts from the repo\'s defaults, and an explicit false turns one off', async () => {
    s = testServer();
    new RepoStore(s.db).update('repo-1', { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }], jobDefaults: { agent: 'claude:opus', autopilot: true, subagents: true } });
    const c = await connect(s.userToken);
    const on = (await call(c, 'job_create', { ticketKey: 'BOT-4', repoId: 'repo-1', ticketText: 'x' })).json.job;
    expect(on.config).toMatchObject({ model: 'opus', autoApprovePlan: true, autoPush: true, subagents: true });
    const off = (await call(c, 'job_create', { ticketKey: 'BOT-5', repoId: 'repo-1', ticketText: 'x', autopilot: false, subagents: false })).json.job;
    expect(off.config).toMatchObject({ model: 'opus', autoApprovePlan: false, autoPush: false, subagents: false });
  });

  it('job_upload without a job id makes a pending upload that job_create takes in attachmentIds', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    const up = await call(c, 'job_upload', { name: 'notes.md', dataBase64: Buffer.from('# context').toString('base64') });
    expect(up.json.upload).toMatchObject({ name: 'notes.md', kind: 'text' });
    const created = await call(c, 'job_create', { ticketKey: 'BOT-2', repoId: 'repo-1', ticketText: 'Add a greeting', attachmentIds: [up.json.upload.id] });
    const id = created.json.job.id as JobId;
    const ctx = JSON.parse(s.store.getArtifact(s.store.latestArtifact(id, 'ticket_context')!.artifactId)!.content);
    expect(ctx.attachments).toMatchObject([{ id: up.json.upload.id, source: 'operator', name: 'notes.md' }]);
    expect((await call(c, 'job_create', { ticketKey: 'BOT-3', repoId: 'repo-1', ticketText: 'x', attachmentIds: [up.json.upload.id] })).text).toMatch(/^upload_not_found/);
  });

  it('job_create without a templateId uses the repo\'s defaultTemplate', async () => {
    s = testServer();
    await s.app.inject({ method: 'PUT', url: '/repos/repo-1', headers: s.user, payload: { profile: { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }], defaultTemplate: 'quick' } } });
    const c = await connect(s.userToken);
    const created = await call(c, 'job_create', { ticketKey: 'BOT-1', repoId: 'repo-1', ticketText: 'Add a greeting' });
    expect(created.json.job.templateId).toBe('quick');
    expect((await call(c, 'repo_list')).json.repos[0].defaultTemplate).toBe('quick');
  });

  it('creates a job and reads it back with its allowed actions', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    expect((await call(c, 'repo_list')).json.repos.map((r: { id: string }) => r.id)).toEqual(['repo-1']);
    const created = await call(c, 'job_create', { ticketKey: 'BOT-1', repoId: 'repo-1', ticketText: 'Add a greeting', skills: ['frontend-quality'], autopilot: true, phaseModels: { review: 'opus' } });
    expect(created.isError).toBe(false);
    const id = created.json.job.id;
    expect(created.json.job).toMatchObject({ status: 'queued', templateId: 'standard', config: { skills: ['frontend-quality'], autoApprovePlan: true, autoPush: true, phaseModels: { review: 'opus' } } });
    const got = await call(c, 'job_get', { jobId: id });
    expect(got.json).toMatchObject({ job: { id, ticketKey: 'BOT-1' }, allowedActions: expect.arrayContaining(['cancel', 'message']), gateSubject: null });
    expect((await call(c, 'job_list', { status: 'queued' })).json.jobs.map((j: { id: string }) => j.id)).toEqual([id]);
    expect((await call(c, 'job_artifact', { jobId: id, kind: 'ticket' })).json).toMatchObject({ revision: 1, content: 'Add a greeting' });
    const events = s.store.eventsAfter(id, 0, 10);
    expect(events[0]!.event.actor).toEqual({ kind: 'user', id: 'alice' });
  });

  it('a stale gate subject is a tool error that names the code, and the current subject approves', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    const id = (await call(c, 'job_create', { ticketKey: 'BOT-2', repoId: 'repo-1', ticketText: 'x' })).json.job.id;
    toPlanGate(id);
    const got = await call(c, 'job_get', { jobId: id });
    expect(got.json).toMatchObject({ gateSubject: 'plan@1', planSummary: 'Add a greeting' });
    const stale = await call(c, 'job_command', { jobId: id, command: { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@0' } });
    expect(stale.isError).toBe(true);
    expect(stale.text).toMatch(/^stale_subject: /);
    const ok = await call(c, 'job_command', { jobId: id, command: { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1' } });
    expect(ok.json.job).toMatchObject({ status: 'queued', phase: 'implementation' });
    const msg = await call(c, 'job_command', { jobId: id, command: { type: 'message', body: 'keep it small' } });
    expect(msg.isError).toBe(false);
    expect(s.store.queuedMessages(id).map(m => m.body)).toEqual(['keep it small']);
    expect((await call(c, 'job_command', { jobId: id, command: { type: 'explode' } })).text).toMatch(/^invalid_request: /);
    expect((await call(c, 'job_command', { jobId: id, command: { type: 'continueJob', body: 'one more thing' } })).text).toMatch(/^not_allowed_in_status: /);
    expect((await call(c, 'job_get', { jobId: 'nope' })).text).toMatch(/^job_not_found: /);
  });

  it('at the PR approval job_approve marks the job complete, job_reject is refused, and the tools say so', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    s.store.append(JOB, standardRun());
    const got = await call(c, 'job_get', { jobId: JOB });
    expect(got.json).toMatchObject({ job: { status: 'waiting', gate: 'pr_gate', prState: 'open' }, gateSubject: 'commit@abc', workingCopy: 'kept' });
    expect(got.json.allowedActions).toEqual(expect.arrayContaining(['decideGate', 'continueJob']));
    expect((await call(c, 'job_reject', { jobId: JOB, subject: 'commit@abc' })).text).toMatch(/^pr_gate_reject: /);
    expect((await call(c, 'job_approve', { jobId: JOB, gate: 'pr_gate', subject: 'commit@abc' })).json.job).toMatchObject({ status: 'done' });
    const { tools } = await c.listTools();
    const text = (name: string) => tools.find(t => t.name === name)!.description!;
    expect(text('job_approve')).toContain('PR approval');
    expect(text('job_reject')).toContain('pr_gate_reject');
    expect(text('job_command')).toContain('"pr_gate"');
    expect(text('job_command')).not.toContain('job_not_pushed');
  });

  it('job_wait returns when the job reaches a waiting status, or on timeout with the current state', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    const id = (await call(c, 'job_create', { ticketKey: 'BOT-3', repoId: 'repo-1', ticketText: 'x' })).json.job.id;
    const quick = await call(c, 'job_wait', { jobId: id, until: ['waiting'], timeoutSeconds: 0.2 });
    expect(quick.json).toMatchObject({ reached: false, job: { status: 'queued' } });
    setTimeout(() => toPlanGate(id), 100);
    const waited = await call(c, 'job_wait', { jobId: id, timeoutSeconds: 5 });
    expect(waited.json).toMatchObject({ reached: true, job: { status: 'waiting', gate: 'plan' }, gateSubject: 'plan@1' });
  });

  it('job_approve approves the current gate bound to its subject; pause and resume work by name', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    const id = (await call(c, 'job_create', { ticketKey: 'BOT-5', repoId: 'repo-1', ticketText: 'x' })).json.job.id;
    expect((await call(c, 'job_pause', { jobId: id })).json.job.status).toBe('paused');
    expect((await call(c, 'job_resume', { jobId: id })).json.job.status).toBe('queued');
    expect((await call(c, 'job_approve', { jobId: id, subject: 'plan@1' })).text).toMatch(/^wrong_gate: /);
    toPlanGate(id);
    expect((await call(c, 'job_approve', { jobId: id, subject: 'plan@0' })).text).toMatch(/^stale_subject: /);
    const ok = await call(c, 'job_approve', { jobId: id, subject: 'plan@1', note: 'looks right' });
    expect(ok.json.job).toMatchObject({ status: 'queued', phase: 'implementation', approvedPlanRevision: 1 });
    expect(s.store.eventsAfter(id, 0, 100).map(e => e.event).find(e => e.type === 'gate.decided')).toMatchObject({ decision: 'approve', note: 'looks right', actor: { kind: 'user', id: 'alice' } });
  });

  it('repo_create registers a checkout and says the runner must list it', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    const r = await call(c, 'repo_create', { id: 'admin-app', name: 'Admin-App', path: '/Users/me/src/Admin-App', defaultBase: 'develop', setup: ['pnpm install --frozen-lockfile'], verify: [{ name: 'build', command: 'pnpm build' }], codeHost: 'azure-devops' });
    expect(r.json.repo).toMatchObject({ id: 'admin-app', profile: { path: '/Users/me/src/Admin-App', defaultBase: 'develop', codeHost: { type: 'azure-devops' } } });
    expect(r.json.next).toMatch(/repoIds/);
    expect((await call(c, 'repo_list')).json.repos.map((x: { id: string }) => x.id)).toContain('admin-app');
    expect((await call(c, 'repo_create', { id: 'admin-app', name: 'x', path: '/x', verify: [{ name: 't', command: 'true' }] })).text).toMatch(/^repo_exists: /);
    expect((await call(c, 'repo_create', { name: 'x', path: 'relative/path', verify: [{ name: 't', command: 'true' }] })).text).toMatch(/^invalid_request: /);
  });

  it('job_activity returns the live transcript', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    const id = (await call(c, 'job_create', { ticketKey: 'BOT-4', repoId: 'repo-1', ticketText: 'x' })).json.job.id;
    s.store.appendActivity(id, null, [{ kind: 'text', payload: { text: 'reading the router' } }], 't');
    expect((await call(c, 'job_activity', { jobId: id })).json.items).toEqual([expect.objectContaining({ kind: 'text', payload: { text: 'reading the router' } })]);
  });

  it('job_comments lists your drafts, and sendBackToFix with an unknown id is named', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    const id = (await call(c, 'job_create', { ticketKey: 'BOT-5', repoId: 'repo-1', ticketText: 'x' })).json.job.id;
    s.store.comments.create(id, { file: 'a.ts', startLine: 1, endLine: 1, commit: 'abc', quote: 'x', body: 'rename x' }, { kind: 'user', id: 'alice' }, 't');
    expect((await call(c, 'job_comments', { jobId: id })).json.comments).toEqual([expect.objectContaining({ file: 'a.ts', body: 'rename x', status: 'draft' })]);
    const r = await call(c, 'job_command', { jobId: id, command: { type: 'sendBackToFix', commentIds: ['nope'] } });
    expect(r.text).toMatch(/^comment_not_found:/);
  });

  it('updatePlan needs no message id, and before the push approval it is refused by name (plan 48)', async () => {
    s = testServer();
    const c = await connect(s.userToken);
    const id = (await call(c, 'job_create', { ticketKey: 'BOT-6', repoId: 'repo-1', ticketText: 'x' })).json.job.id;
    const r = await call(c, 'job_command', { jobId: id, command: { type: 'updatePlan', body: 'Show the rejection reason', then: 'fix' } });
    expect(r.text).toMatch(/^not_allowed_in_status:/);
  });

  it('requires a user token: none is 401 and a runner token is 403', async () => {
    s = testServer();
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    expect((await fetch(`${url}/mcp`, { method: 'POST', headers, body })).status).toBe(401);
    expect((await fetch(`${url}/mcp`, { method: 'POST', headers: { ...headers, authorization: `Bearer ${s.runnerToken}` }, body })).status).toBe(403);
  });
});
