import { describe, it, expect, afterEach } from 'vitest';
import { allowedActions, type JobId, type PhaseRunId } from '@runner-next/core';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const ROUTES: Array<[string, string]> = [
  ['POST', '/jobs'], ['GET', '/jobs'], ['GET', '/jobs/x'], ['POST', '/jobs/x/commands'], ['GET', '/jobs/x/events'],
  ['GET', '/jobs/x/stream'], ['GET', '/artifacts/x'], ['POST', '/jobs/x/plan'], ['GET', '/templates'], ['GET', '/jobs/x/artifacts'], ['POST', '/auth/codes'],
];

async function toPlanGate(s: TestServer, id: JobId) {
  const claim = s.dispatcher.claimNext('runner-1', ['repo-1'])!;
  const actor = { kind: 'runner' as const, id: 'runner-1' };
  s.dispatcher.runner(id, { type: 'report', generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] }, actor);
  s.dispatcher.runner(id, { type: 'startPhase', generation: claim.generation, phaseId: 'analysis', phaseRunId: 'p1' as PhaseRunId }, actor);
  s.dispatcher.runner(id, { type: 'report', generation: claim.generation, phaseRunId: 'p1' as PhaseRunId, events: [
    { type: 'phase.output_submitted', output: 'plan', content: 'plan one' }, { type: 'phase.succeeded', phaseId: 'analysis' }] }, actor);
}

describe('operator http api', () => {
  it('healthz needs no token', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it('every other route without a token is 401', async () => {
    s = testServer();
    for (const [method, url] of ROUTES) {
      const res = await s.app.inject({ method: method as any, url });
      expect(`${method} ${url} ${res.statusCode}`).toBe(`${method} ${url} 401`);
      expect(res.json().code).toBe('unauthorized');
    }
  });

  it('POST /jobs without a templateId uses the repo\'s defaultTemplate, else standard', async () => {
    s = testServer();
    const make = async () => (await s.app.inject({ method: 'POST', url: '/jobs', headers: s.user, payload: { ticketKey: 'ABC-1', repoId: 'repo-1', ticketText: 'x' } })).json().job.templateId;
    expect(await make()).toBe('standard');
    await s.app.inject({ method: 'PUT', url: '/repos/repo-1', headers: s.user, payload: { profile: { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }], defaultTemplate: 'quick' } } });
    expect(await make()).toBe('quick');
    const named = await s.app.inject({ method: 'POST', url: '/jobs', headers: s.user, payload: { ticketKey: 'ABC-2', repoId: 'repo-1', templateId: 'standard', ticketText: 'x' } });
    expect(named.json().job.templateId).toBe('standard');
  });

  it('a runner token on POST /jobs is 403', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'POST', url: '/jobs', headers: s.runner, payload: { ticketKey: 'A', repoId: 'r', templateId: 'standard' } });
    expect(res.statusCode).toBe(403);
  });

  it('POST /jobs creates a queued job with the default config', async () => {
    s = testServer();
    const { res, id } = await createJob(s, { ticketText: 'Do the thing' });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.job).toMatchObject({ status: 'queued', phase: 'analysis', ticketKey: 'ABC-1', config: { provider: 'claude', model: 'sonnet' } });
    expect('budgetUsd' in body.job.config).toBe(false);
    expect(body.allowedActions).toContain('cancel');
    expect(s.store.latestArtifact(id, 'ticket')).toMatchObject({ revision: 1 });
  });

  it('GET /jobs gives each job a card: ticket title, diff size, and the tool it is using while it runs', async () => {
    s = testServer();
    const { id } = await createJob(s, { ticketText: '# Credit balance search needs both dates\n\nThe search sends one date.' });
    s.store.putArtifact(id, null, { kind: 'diff', content: JSON.stringify({ additions: 61, deletions: 3, files: [{}, {}, {}] }) });
    const cards = async () => (await s.app.inject({ method: 'GET', url: '/jobs', headers: s.user })).json().cards;
    expect((await cards())[id]).toEqual({ title: 'Credit balance search needs both dates', now: null, diff: { files: 3, additions: 61, deletions: 3 }, terminal: null, movedAt: s.store.eventsAfter(id, 0, 1000).at(-1)!.event.at });

    const claim = s.dispatcher.claimNext('runner-1', ['repo-1'])!;
    const actor = { kind: 'runner' as const, id: 'runner-1' };
    s.dispatcher.runner(id, { type: 'report', generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] }, actor);
    s.dispatcher.runner(id, { type: 'startPhase', generation: claim.generation, phaseId: 'analysis', phaseRunId: 'p1' as PhaseRunId }, actor);
    s.store.appendActivity(id, 'p1' as PhaseRunId, [
      { kind: 'tool_use', payload: { id: 't1', name: 'Read', input: { file_path: '/w/src/pages/Requests.tsx' } } },
      { kind: 'tool_result', payload: { id: 't1', ok: true } },
    ], '2026-11-24T10:00:00Z');
    expect((await cards())[id].now).toEqual({ tool: 'Read', target: '/w/src/pages/Requests.tsx' });
  });

  it('a card title comes from the fetched Jira summary when there is one', async () => {
    s = testServer();
    const { id } = await createJob(s, { ticketText: 'ignored' });
    s.store.putArtifact(id, null, { kind: 'ticket_context', content: JSON.stringify({ key: 'ABC-1', summary: 'Refund export times out' }) });
    const res = await s.app.inject({ method: 'GET', url: '/jobs', headers: s.user });
    expect(res.json().cards[id].title).toBe('Refund export times out');
  });

  it('GET /templates lists the pipeline templates', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'GET', url: '/templates', headers: s.user });
    expect(res.json().templates.map((t: any) => t.id)).toEqual(['standard', 'quick', 'standard-ui']);
    for (const t of res.json().templates) expect(t.phases.at(-1)).toMatchObject({ id: 'pr_gate', kind: 'gate' });
  });

  it('a job config that names a budget is 409 invalid_config: the budget is gone', async () => {
    s = testServer();
    const { res } = await createJob(s, { config: { budgetUsd: 5 } });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('invalid_config');
    const { id } = await createJob(s);
    const cfg = await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'configure', config: { budgetUsd: 5 } } });
    expect(cfg.statusCode).toBe(400);
    expect(cfg.json()).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('budgetUsd') });
  });

  it('a command on a done job is 409 job_terminal', async () => {
    s = testServer();
    const { id } = await createJob(s);
    await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'cancel' } });
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'pause' } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'job_terminal' });
  });

  it('a malformed command body is 400', async () => {
    s = testServer();
    const { id } = await createJob(s);
    for (const payload of [{ type: 'explode' }, { type: 'rewind', toPhase: 'analysis' }, { type: 'createJob' }]) {
      const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload });
      expect(res.statusCode).toBe(400);
    }
  });

  it('GET /jobs/:id returns allowedActions matching core.allowedActions', async () => {
    s = testServer();
    const { id } = await createJob(s);
    await toPlanGate(s, id);
    const res = await s.app.inject({ method: 'GET', url: `/jobs/${id}`, headers: s.user });
    const body = res.json();
    expect(body.allowedActions).toEqual(allowedActions(body.job));
    expect(body.gateSubject).toBe('plan@1');
    expect(body.phaseRuns).toHaveLength(1);
    expect(body.lease).toMatchObject({ holderId: 'runner-1', generation: 1 });
    expect((await s.app.inject({ method: 'GET', url: '/jobs/nope', headers: s.user })).statusCode).toBe(404);
  });

  it('the actor on stored events is the token subject, not a body field', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'message', body: 'hi', actor: 'someone-else' } });
    expect(res.statusCode).toBe(200);
    const events = s.store.eventsAfter(id, 0, 10);
    expect(events.at(-1)!.event).toMatchObject({ type: 'message.queued', body: 'hi', actor: { kind: 'user', id: 'alice' } });
  });

  it('events endpoint pages by seq', async () => {
    s = testServer();
    const { id } = await createJob(s);
    await toPlanGate(s, id);
    const first = (await s.app.inject({ method: 'GET', url: `/jobs/${id}/events?limit=2`, headers: s.user })).json().events;
    expect(first.map((e: any) => e.event.type)).toEqual(['job.created', 'job.claimed']);
    const rest = (await s.app.inject({ method: 'GET', url: `/jobs/${id}/events?after=${first[1].seq}`, headers: s.user })).json().events;
    expect(rest.map((e: any) => e.event.type)).toEqual(['preflight.passed', 'phase.started', 'phase.output_submitted', 'phase.succeeded']);
  });

  it('a preview needs one set up in the repo profile', async () => {
    s = testServer();
    const { id } = await createJob(s);
    await toPlanGate(s, id);
    const refused = await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'previewStart' } });
    expect(refused.json()).toMatchObject({ code: 'preview_not_configured' });
    await s.app.inject({ method: 'PUT', url: '/repos/repo-1', headers: s.user, payload: { profile: { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }], environments: [{ name: 'Dev', apps: [{ name: 'admin', command: 'npm run start:dev', port: 5055 }] }] } } });
    const started = await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'previewStart' } });
    expect(started.json().job.previews).toEqual({ admin: { status: 'starting', url: null, detail: null } });
  });

  it('revising the plan stores a new artifact and moves the gate subject', async () => {
    s = testServer();
    const { id } = await createJob(s);
    await toPlanGate(s, id);
    const bad = await s.app.inject({ method: 'POST', url: `/jobs/${id}/plan`, headers: s.user, payload: { content: JSON.stringify({ summary: 'no steps', steps: [], risks: [], readiness: 'ready' }) } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: 'invalid_plan', message: expect.stringContaining('steps') });
    expect((await s.app.inject({ method: 'POST', url: `/jobs/${id}/plan`, headers: s.user, payload: { content: 'not json' } })).json().code).toBe('invalid_plan');
    const two = JSON.stringify({ summary: 'plan two', steps: [{ title: 's', detail: '', files: [] }], risks: [], readiness: 'ready' });
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/plan`, headers: s.user, payload: { content: two } });
    expect(res.statusCode).toBe(200);
    expect(res.json().job.planRevision).toBe(2);
    const latest = s.store.latestArtifact(id, 'plan')!;
    const art = await s.app.inject({ method: 'GET', url: `/artifacts/${latest.artifactId}`, headers: s.user });
    expect(art.json()).toMatchObject({ kind: 'plan', revision: 2, content: two });
    const list = await s.app.inject({ method: 'GET', url: `/jobs/${id}/artifacts`, headers: s.user });
    expect(list.json().artifacts.map((a: any) => `${a.kind}@${a.revision}`)).toEqual(['plan@1', 'plan@2', 'ticket@1']);
  });

  it('stream replays events after Last-Event-ID', async () => {
    s = testServer();
    const { id } = await createJob(s);
    await toPlanGate(s, id);
    const all = s.store.eventsAfter(id, 0, 100);
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    const ctrl = new AbortController();
    const res = await fetch(`${url}/jobs/${id}/stream`, { headers: { ...s.user, 'last-event-id': String(all[3]!.seq) }, signal: ctrl.signal });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    let text = '';
    const want = all.length - 4 + 1;
    setTimeout(() => s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'message', body: 'live' } }), 50);
    while ((text.match(/^id: /gm) ?? []).length < want) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
    }
    ctrl.abort();
    const ids = [...text.matchAll(/^id: (\d+)$/gm)].map(m => Number(m[1]));
    expect(ids.slice(0, all.length - 4)).toEqual(all.slice(4).map(e => e.seq));
    expect(text).toContain('"message.queued"');
  });
});
