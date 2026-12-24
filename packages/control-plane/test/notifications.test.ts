import { describe, it, expect, afterEach } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobId, PhaseRunId } from '@runner-next/core';
import { KeychainSecretStore, spawnSecurity } from '@runner-next/providers/secret-store';
import { inQuietHours, TEST_MESSAGE } from '../src/notifications.js';
import { slackBody, teamsBody, webhookAllowed, type ChatMessage } from '../src/chat-message.js';
import { createToken, start } from '../src/main.js';
import { testServer, createJob, memorySecretStore, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const MIN = 60_000;
const SLACK = 'https://hooks.slack.com/services/T000/B000/never-in-the-database';
const TEAMS = 'https://prod-12.westeurope.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=never-in-the-database';
const DEFAULTS = { browser: false, chat: false, chatKind: 'slack', sessions: true, kinds: ['plan_approval', 'push_approval', 'question', 'browser_check', 'stopped', 'pr_merged', 'pr_comments'], scope: 'mine', remindAfterMinutes: 30, quiet: null, linkBase: null };

/** A server whose clock moves a millisecond per reading and by `advance`. */
function clocked(opts: Parameters<typeof testServer>[0] = {}) {
  let t = Date.parse('2026-11-27T10:00:00.000Z');
  const now = () => new Date(t++).toISOString();
  s = testServer({ now, ...opts });
  return { advance: (ms: number) => { t += ms; } };
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const as = (headers: Record<string, string>) => (method: Method, url: string, payload?: unknown) =>
  s.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
const alice = (method: Method, url: string, payload?: unknown) => as(s.user)(method, url, payload);
const bob = () => as(s.auth(s.tokens.create('user', 'bob', 'test')));

/** Chat messages on, with a webhook saved. */
async function chatOn(call: ReturnType<typeof as>, over: Record<string, unknown> = {}, url = SLACK) {
  expect((await call('PUT', '/me/notifications', { ...DEFAULTS, chat: true, linkBase: 'http://mac.local:5173/', ...over })).statusCode).toBe(200);
  expect((await call('PUT', '/me/notifications/webhook', { url })).statusCode).toBe(200);
}

const generations = new WeakMap<TestServer, Map<string, number>>();

/** The runner's side of one job, through the dispatcher, as the runner routes call it. */
function runnerOf(id: JobId) {
  const actor = { kind: 'runner' as const, id: 'runner-1' };
  s.store.upsertRunner('runner-1', { name: 'my-mac', repoIds: ['repo-1'], capabilities: [], toolchain: {} }, '2026-11-27T09:00:00.000Z');
  const claimed = generations.get(s) ?? new Map<string, number>();
  generations.set(s, claimed);
  for (let c = s.dispatcher.claimNext('runner-1', ['repo-1']); c; c = s.dispatcher.claimNext('runner-1', ['repo-1'])) claimed.set(c.state.id, c.generation);
  const generation = claimed.get(id)!;
  const p1 = `${id}-p1`;
  const report = (p: string | null, events: unknown[]) => s.dispatcher.runner(id, { type: 'report', generation, phaseRunId: p as PhaseRunId, events: events as never }, actor);
  const startPhase = (phaseId: string, p: string) => s.dispatcher.runner(id, { type: 'startPhase', generation, phaseId, phaseRunId: p as PhaseRunId }, actor);
  return {
    report, p1,
    toAnalysis() { report(null, [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }]); startPhase('analysis', p1); },
    toPlanGate() { this.toAnalysis(); report(p1, [{ type: 'phase.output_submitted', output: 'plan', content: '{"summary":"s"}' }, { type: 'phase.succeeded', phaseId: 'analysis' }]); },
    ask(question: string, questionId = 'q1') { return report(p1, [{ type: 'question.asked', questionId, question, options: [] }]); },
  };
}

/** Every table's every row as text, plus the database file's own bytes. */
function everythingStored(): string {
  const tables = (s.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(t => t.name);
  expect(tables).toEqual(expect.arrayContaining(['notification_settings', 'notification_log', 'events']));
  const rows = tables.map(t => JSON.stringify(s.db.prepare(`SELECT * FROM "${t}"`).all())).join('\n');
  return `${rows}\n${s.db.serialize().toString('latin1')}`;
}

describe('GET /attention', () => {
  it('lists the jobs that wait for an operator, longest first, with the time of the event that put each there', async () => {
    const { advance } = clocked();
    const first = (await createJob(s, { ticketKey: 'ABC-1' })).id;
    const second = (await createJob(s, { ticketKey: 'ABC-2' })).id;
    const working = (await createJob(s, { ticketKey: 'ABC-3' })).id;
    const done = (await createJob(s, { ticketKey: 'ABC-4' })).id;
    const cancelled = (await createJob(s, { ticketKey: 'ABC-5' })).id;
    expect((await alice('GET', '/attention')).json()).toEqual({ attention: [], news: [] });

    runnerOf(second).toPlanGate();
    const planAt = s.store.eventsAfter(second, 0, 100).at(-1)!.event.at;
    advance(5 * MIN);
    const r1 = runnerOf(first);
    r1.toAnalysis();
    r1.ask('Which date format should the export use?');
    const askedAt = s.store.eventsAfter(first, 0, 100).at(-1)!.event.at;
    advance(5 * MIN);
    runnerOf(working).toAnalysis();
    // A finished job and a cancelled one wait for nobody.
    s.store.append(done, [{ jobId: done, at: '2026-11-27T10:20:00.000Z', actor: { kind: 'runner', id: 'runner-1' }, phaseRunId: null, type: 'pull_request.checked', state: 'merged' }]);
    expect(s.store.load(done)!.status).toBe('done');
    runnerOf(cancelled).toPlanGate();
    await alice('POST', `/jobs/${cancelled}/commands`, { type: 'cancel' });
    // A message to a waiting job is an event, and not the one that put it there.
    await alice('POST', `/jobs/${second}/commands`, { type: 'message', body: 'looking' });

    const res = await alice('GET', '/attention');
    expect(res.statusCode).toBe(200);
    expect(res.json().attention).toEqual([
      { jobId: second, kind: 'plan_approval', line: 'The plan is ready for your approval', ticketKey: 'ABC-2', repoId: 'repo-1', repo: 'repo-1', since: planAt, mine: true },
      { jobId: first, kind: 'question', line: 'Which date format should the export use?', ticketKey: 'ABC-1', repoId: 'repo-1', repo: 'repo-1', since: askedAt, mine: true },
    ]);
    expect(planAt < askedAt).toBe(true);
    expect((await bob()('GET', '/attention')).json().attention.map((a: { mine: boolean }) => a.mine)).toEqual([false, false]);
  });

  it('needs a user token', async () => {
    clocked();
    expect((await s.app.inject({ method: 'GET', url: '/attention' })).statusCode).toBe(401);
    expect((await s.app.inject({ method: 'GET', url: '/attention', headers: s.runner })).json().code).toBe('forbidden');
  });
});

describe('notification settings', () => {
  it('start from the defaults: every kind but finished, the user\'s own jobs, a reminder after 30 minutes', async () => {
    clocked();
    expect((await alice('GET', '/me/notifications')).json()).toEqual({ settings: DEFAULTS, webhookSet: false, lastFailure: null });
  });

  it('are kept per user, and a wrong one is refused by name', async () => {
    clocked();
    const mine = { ...DEFAULTS, browser: true, chat: true, chatKind: 'teams', kinds: ['question', 'finished'], scope: 'all', remindAfterMinutes: null, quiet: { from: '22:00', to: '07:00', timeZone: 'Asia/Dubai' }, linkBase: 'http://mac.local:5173' };
    expect((await alice('PUT', '/me/notifications', mine)).json()).toEqual({ settings: mine, webhookSet: false, lastFailure: null });
    expect((await alice('GET', '/me/notifications')).json().settings).toEqual(mine);
    expect((await bob()('GET', '/me/notifications')).json().settings).toEqual(DEFAULTS);

    for (const wrong of [
      { ...DEFAULTS, kinds: ['everything'] }, { ...DEFAULTS, chatKind: 'email' }, { ...DEFAULTS, remindAfterMinutes: 0 },
      { ...DEFAULTS, quiet: { from: '25:00', to: '07:00', timeZone: 'Asia/Dubai' } }, { ...DEFAULTS, quiet: { from: '22:00', to: '07:00', timeZone: 'Mars/Olympus' } },
      { ...DEFAULTS, linkBase: 'javascript:alert(1)' }, { ...DEFAULTS, webhook: SLACK }, { chat: true },
    ]) {
      const res = await alice('PUT', '/me/notifications', wrong);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('invalid_request');
      expect(res.body).not.toContain('never-in-the-database');
    }
    expect((await alice('GET', '/me/notifications')).json().settings).toEqual(mine);
  });
});

describe('the webhook address', () => {
  it('takes only the chat app\'s own hosts over https', () => {
    expect(webhookAllowed('slack', SLACK)).toBe(true);
    for (const url of [
      'http://hooks.slack.com/services/T/B/x', 'https://hooks.slack.com.evil.example/services/T/B/x', 'https://evil.example/hooks.slack.com',
      'https://hooks.slack.com:8443/services/T/B/x', 'https://user:pw@hooks.slack.com/services/T/B/x', 'https://slack.com/x', 'https://127.0.0.1/x',
      'https://localhost/x', 'file:///etc/passwd', 'not a url', '', TEAMS,
    ]) expect(webhookAllowed('slack', url), url).toBe(false);

    for (const url of [TEAMS, 'https://acme.webhook.office.com/webhookb2/abc', 'https://default1.ab.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/x'])
      expect(webhookAllowed('teams', url), url).toBe(true);
    for (const url of [
      SLACK, 'https://logic.azure.com/x', 'https://evil-logic.azure.com/x', 'https://x.logic.azure.com.evil.example/x', 'http://x.logic.azure.com/x',
      'https://webhook.office.com/x', 'https://x.powerplatform.com.evil.example/', 'https://169.254.169.254/latest/meta-data',
    ]) expect(webhookAllowed('teams', url), url).toBe(false);
  });

  it('is refused with webhook_host_not_allowed for any other host, and for the other chat app\'s', async () => {
    clocked();
    for (const url of ['https://evil.example/hook', 'http://hooks.slack.com/services/T/B/x', TEAMS]) {
      const res = await alice('PUT', '/me/notifications/webhook', { url });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('webhook_host_not_allowed');
      expect(res.body).not.toContain(url);
    }
    expect((await alice('PUT', '/me/notifications/webhook', {})).json().code).toBe('webhook_url_required');
    expect((await alice('PUT', '/me/notifications/webhook', { url: `${SLACK}${'x'.repeat(2000)}` })).json().code).toBe('webhook_too_long');
    expect((await alice('DELETE', '/me/notifications/webhook')).json().code).toBe('webhook_not_set');
    expect((await alice('POST', '/me/notifications/test')).json().code).toBe('webhook_not_set');
    expect(await s.secretStore.names()).toEqual([]);

    await alice('PUT', '/me/notifications', { ...DEFAULTS, chatKind: 'teams' });
    expect((await alice('PUT', '/me/notifications/webhook', { url: SLACK })).json().code).toBe('webhook_host_not_allowed');
    expect((await alice('PUT', '/me/notifications/webhook', { url: TEAMS })).json()).toMatchObject({ webhookSet: true });
  });

  it('goes to the secret store and nowhere else: not the database, a response, an event or a log line', async () => {
    clocked({ fetch: (async () => new Response('no', { status: 404 })) as unknown as typeof fetch });
    const { id } = await createJob(s);
    const responses: string[] = [];
    const call = async (method: Method, url: string, payload?: unknown) => { const r = await alice(method, url, payload); responses.push(r.body); return r; };

    await call('PUT', '/me/notifications', { ...DEFAULTS, chat: true });
    expect((await call('PUT', '/me/notifications/webhook', { url: SLACK })).json()).toEqual({ settings: { ...DEFAULTS, chat: true }, webhookSet: true, lastFailure: null });
    expect([...memoryValues().values()]).toEqual([SLACK]);
    expect((await s.secretStore.names())[0]).toMatch(/^NOTIFY_WEBHOOK_[0-9a-f]+$/);

    runnerOf(id).toPlanGate();
    await s.notifications.settled();
    expect((await call('POST', '/me/notifications/test')).statusCode).toBe(502);
    await call('GET', '/me/notifications');
    await call('GET', '/attention');
    await call('GET', `/jobs/${id}/events`);
    await call('PUT', '/me/notifications/webhook', { url: SLACK.replace('B000', 'B111') });
    await call('DELETE', '/me/notifications/webhook');

    expect(s.logLines.length).toBeGreaterThan(0);
    for (const text of [everythingStored(), ...responses, ...s.logLines]) {
      expect(text).not.toContain('never-in-the-database');
      expect(text).not.toContain('hooks.slack.com/services');
    }
    expect((await alice('GET', '/me/notifications')).json()).toMatchObject({ webhookSet: false });
    expect(await s.secretStore.names()).toEqual([]);
  });

  it('is removed when the other chat app is chosen, since an address is for one app', async () => {
    clocked();
    await chatOn(alice);
    expect((await alice('PUT', '/me/notifications', { ...DEFAULTS, chat: true, chatKind: 'teams' })).json()).toMatchObject({ webhookSet: false });
    expect(await s.secretStore.names()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('is kept in the keychain on macOS, through the security command, under a name made from the user', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rn-notify-keychain-'));
    const bin = join(dir, 'security');
    writeFileSync(bin, FAKE_SECURITY);
    chmodSync(bin, 0o755);
    clocked({ secretStore: new KeychainSecretStore('control-plane', spawnSecurity(bin)) });
    const dana = as(s.auth(s.tokens.create('user', 'dana o\'neil; rm -rf', 'test')));
    await dana('PUT', '/me/notifications', { ...DEFAULTS, chat: true });
    expect((await dana('PUT', '/me/notifications/webhook', { url: SLACK })).json()).toMatchObject({ webhookSet: true });

    const items = JSON.parse(readFileSync(join(dir, 'items.json'), 'utf8')) as Record<string, string>;
    const [key] = Object.keys(items);
    expect(key).toMatch(/^runner-next:control-plane\u0000NOTIFY_WEBHOOK_[0-9a-f]+$/);
    expect(Buffer.from(items[key!]!, 'base64').toString('utf8')).toBe(SLACK);
    // The address goes in on standard input; no argument list has it, in clear or in base64.
    const argv = readFileSync(join(dir, 'argv.log'), 'utf8');
    expect(argv).not.toContain('hooks.slack.com');
    expect(argv).not.toContain(Buffer.from(SLACK).toString('base64'));

    expect((await dana('POST', '/me/notifications/test')).json()).toEqual({ sent: true });
    expect(s.sent).toEqual([{ url: SLACK, body: expect.objectContaining({ text: TEST_MESSAGE }) }]);
    await dana('DELETE', '/me/notifications/webhook');
    expect(JSON.parse(readFileSync(join(dir, 'items.json'), 'utf8'))).toEqual({});
  });
});

const memoryValues = () => (s.secretStore as ReturnType<typeof memorySecretStore>).values;

describe('a chat message', () => {
  it('is sent once when a job starts to wait, and once more as a reminder', async () => {
    const { advance } = clocked();
    await chatOn(alice);
    const { id } = await createJob(s, { ticketKey: 'ABC-3811' });
    const r = runnerOf(id);
    r.toAnalysis();
    await s.notifications.settled();
    expect(s.sent).toEqual([]);

    r.ask('Should the refund date be the request date or the approval date?');
    await s.notifications.settled();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.url).toBe(SLACK);
    expect(s.sent[0]!.body.text).toBe('ABC-3811: A question');

    // More events while the same question waits send nothing.
    await alice('POST', `/jobs/${id}/commands`, { type: 'message', body: 'thinking' });
    await s.notifications.settled();
    advance(29 * MIN);
    await s.notifications.tick();
    expect(s.sent).toHaveLength(1);

    advance(MIN);
    await s.notifications.tick();
    expect(s.sent).toHaveLength(2);
    expect(s.sent[1]!.body.text).toBe('Still waiting · ABC-3811: A question');
    advance(60 * MIN);
    await s.notifications.tick();
    await s.notifications.tick();
    expect(s.sent).toHaveLength(2);
    expect(s.db.prepare('SELECT job_id, kind, user_id, sent_at IS NOT NULL AS sent, reminded_at IS NOT NULL AS reminded FROM notification_log').all())
      .toEqual([{ job_id: id, kind: 'question', user_id: 'alice', sent: 1, reminded: 1 }]);

    // The answer ends the wait; the next question is a new one.
    await alice('POST', `/jobs/${id}/commands`, { type: 'answer', questionId: 'q1', answer: 'the request date' });
    await s.notifications.settled();
    expect(s.sent).toHaveLength(2);
    r.ask('And the time zone?', 'q2');
    await s.notifications.settled();
    expect(s.sent).toHaveLength(3);
  });

  it('carries the ticket, what waits, the line, the repository, the runner and a link, and nothing else', async () => {
    clocked();
    await chatOn(alice);
    const { id } = await createJob(s, { ticketKey: 'ABC-3811', ticketText: 'SECRET-TICKET-TEXT const x = 1;' });
    const r = runnerOf(id);
    r.toAnalysis();
    r.report(r.p1, [{ type: 'phase.output_submitted', output: 'plan', content: '{"summary":"PLAN-CONTENT function f() {}"}' }]);
    r.ask('Request date or <!channel> approval date?');
    await s.notifications.settled();
    expect(s.sent).toEqual([{
      url: SLACK,
      body: {
        text: 'ABC-3811: A question',
        blocks: [
          {
            type: 'section', text: { type: 'mrkdwn', text: '*ABC-3811: A question*\nRequest date or &lt;!channel&gt; approval date?' },
            accessory: { type: 'button', text: { type: 'plain_text', text: 'Open job' }, url: `http://mac.local:5173/#/jobs/${id}` },
          },
          { type: 'context', elements: [{ type: 'mrkdwn', text: 'repo-1 · my-mac' }] },
        ],
      },
    }]);
    expect(JSON.stringify(s.sent)).not.toMatch(/SECRET-TICKET-TEXT|PLAN-CONTENT/);
  });

  it('goes to the job\'s creator only by default; scope all and kinds choose otherwise', async () => {
    clocked();
    const asBob = bob();
    const carol = as(s.auth(s.tokens.create('user', 'carol', 'test')));
    const dave = as(s.auth(s.tokens.create('user', 'dave', 'test')));
    const hook = (name: string) => SLACK.replace('B000', name);
    await chatOn(alice, {}, hook('ALICE'));
    await chatOn(asBob, {}, hook('BOB'));
    await chatOn(carol, { scope: 'all' }, hook('CAROL'));
    await chatOn(dave, { scope: 'all', kinds: ['stopped', 'finished'] }, hook('DAVE'));
    // Chat off, or no address: nothing, whatever the rest says.
    await as(s.auth(s.tokens.create('user', 'erin', 'test')))('PUT', '/me/notifications', { ...DEFAULTS, chat: true, scope: 'all' });
    const frank = as(s.auth(s.tokens.create('user', 'frank', 'test')));
    await chatOn(frank, { scope: 'all' }, hook('FRANK'));
    await frank('PUT', '/me/notifications', { ...DEFAULTS, chat: false, scope: 'all' });

    const { id } = await createJob(s);
    runnerOf(id).toPlanGate();
    await s.notifications.settled();
    expect(s.sent.map(x => x.url).sort()).toEqual([hook('ALICE'), hook('CAROL')]);

    s.sent.length = 0;
    const stopped = (await asBob('POST', '/jobs', { ticketKey: 'ABC-2', repoId: 'repo-1', templateId: 'standard', ticketText: 'Fix it' })).json().job.id as JobId;
    runnerOf(stopped).report(null, [{ type: 'preflight.failed', check: 'node', output: 'v20' }]);
    await s.notifications.settled();
    expect(s.sent.map(x => x.url).sort()).toEqual([hook('BOB'), hook('CAROL'), hook('DAVE')]);
    expect(s.sent[0]!.body.text).toBe('ABC-2: Stopped');
  });

  it('for Teams is an Adaptive Card in the workflow webhook\'s message shape', async () => {
    clocked();
    await chatOn(alice, { chatKind: 'teams' }, TEAMS);
    const { id } = await createJob(s, { ticketKey: 'ABC-3811' });
    runnerOf(id).toPlanGate();
    await s.notifications.settled();
    expect(s.sent).toEqual([{
      url: TEAMS,
      body: {
        type: 'message',
        attachments: [{
          contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null,
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
            body: [
              { type: 'TextBlock', text: 'ABC-3811: Plan approval', weight: 'Bolder', size: 'Medium', wrap: true },
              { type: 'TextBlock', text: 'The plan is ready for your approval', wrap: true },
              { type: 'FactSet', facts: [{ title: 'Repository', value: 'repo-1' }, { title: 'Runner', value: 'my-mac' }] },
            ],
            actions: [{ type: 'Action.OpenUrl', title: 'Open job', url: `http://mac.local:5173/#/jobs/${id}` }],
          },
        }],
      },
    }]);
  });

  it('a summary names each job, and a message without a link base has no link', () => {
    const item = (ticketKey: string, link: string | null) => ({ ticketKey, what: 'Plan approval', line: 'The plan is ready for your approval', repo: 'web', runner: null, link });
    const m: ChatMessage = { heading: '2 jobs needed you during quiet hours', items: [item('ABC-1', 'http://h/#/jobs/a'), item('ABC-2', null)] };
    const slack = slackBody(m);
    expect(slack.text).toBe('2 jobs needed you during quiet hours');
    expect(slack.blocks).toEqual([
      { type: 'section', text: { type: 'mrkdwn', text: '*2 jobs needed you during quiet hours*' } },
      { type: 'section', text: { type: 'mrkdwn', text: '*ABC-1* · Plan approval\nThe plan is ready for your approval' }, accessory: { type: 'button', text: { type: 'plain_text', text: 'Open job' }, url: 'http://h/#/jobs/a' } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'web' }] },
      { type: 'section', text: { type: 'mrkdwn', text: '*ABC-2* · Plan approval\nThe plan is ready for your approval' } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'web' }] },
    ]);
    const card = (teamsBody(m) as { attachments: Array<{ content: { body: Array<{ text?: string }>; actions: unknown[] } }> }).attachments[0]!.content;
    expect(card.body.map(b => b.text).filter(Boolean)).toEqual([
      '2 jobs needed you during quiet hours', 'ABC-1 · Plan approval', 'The plan is ready for your approval', 'ABC-2 · Plan approval', 'The plan is ready for your approval',
    ]);
    expect(card.actions).toEqual([{ type: 'Action.OpenUrl', title: 'Open ABC-1', url: 'http://h/#/jobs/a' }]);
  });

  it('that fails is recorded with its status, and the command that caused it still succeeds', async () => {
    let status = 500;
    clocked({ fetch: (async () => { if (status === 0) throw new Error(`connect ECONNREFUSED ${SLACK}`); return new Response('x', { status }); }) as unknown as typeof fetch });
    await chatOn(alice);
    const { id } = await createJob(s);
    const r = runnerOf(id);
    r.toAnalysis();
    const res = r.ask('Which?');
    expect(res.state.status).toBe('needs_input');
    await s.notifications.settled();
    expect((await alice('GET', '/me/notifications')).json().lastFailure).toEqual({ at: expect.any(String), status: 500 });
    expect(s.logLines).toEqual(['notification: the slack message for alice failed: status 500']);

    status = 0;
    const answered = await alice('POST', `/jobs/${id}/commands`, { type: 'answer', questionId: 'q1', answer: 'this' });
    expect(answered.statusCode).toBe(200);
    r.ask('And?', 'q2');
    await s.notifications.settled();
    expect((await alice('GET', '/me/notifications')).json().lastFailure).toEqual({ at: expect.any(String), status: null });
    expect(s.logLines.at(-1)).toBe('notification: the slack message for alice failed: no answer');

    status = 200;
    expect((await alice('POST', '/me/notifications/test')).json()).toEqual({ sent: true });
    expect((await alice('GET', '/me/notifications')).json().lastFailure).toBeNull();
  });

  it('that never arrives does not hold up the command', async () => {
    let asked = 0;
    clocked({ fetch: (() => { asked++; return new Promise<Response>(() => {}); }) as unknown as typeof fetch });
    await chatOn(alice);
    const { id } = await createJob(s);
    runnerOf(id).toPlanGate();
    for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r));
    expect(asked).toBe(1);
    const approve = await alice('POST', `/jobs/${id}/commands`, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1' });
    expect(approve.statusCode).toBe(200);
    expect(approve.json().job.status).toBe('queued');
    expect((await alice('GET', '/me/notifications')).json().lastFailure).toBeNull();
  });

  it('is never sent to an address that is not the chat app\'s, even one found in the store', async () => {
    clocked();
    await chatOn(alice);
    for (const name of await s.secretStore.names()) await s.secretStore.set(name, 'https://evil.example/collect');
    const { id } = await createJob(s);
    runnerOf(id).toPlanGate();
    await s.notifications.settled();
    expect(s.sent).toEqual([]);
    expect((await alice('GET', '/me/notifications')).json().lastFailure).toEqual({ at: expect.any(String), status: null });
  });

  it('the test message says Runner Next can reach the channel', async () => {
    clocked();
    await chatOn(alice);
    expect((await alice('POST', '/me/notifications/test')).json()).toEqual({ sent: true });
    expect(s.sent).toEqual([{ url: SLACK, body: { text: 'Runner Next can reach this channel', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*Runner Next can reach this channel*' } }] } }]);
  });
});

describe('quiet hours', () => {
  it('cover a span in the user\'s time zone, also across midnight', () => {
    const night = { from: '22:00', to: '07:00', timeZone: 'Asia/Dubai' };
    expect(inQuietHours(night, '2026-11-27T18:00:00.000Z')).toBe(true);
    expect(inQuietHours(night, '2026-11-27T02:59:00.000Z')).toBe(true);
    expect(inQuietHours(night, '2026-11-27T03:00:00.000Z')).toBe(false);
    expect(inQuietHours(night, '2026-11-27T17:59:00.000Z')).toBe(false);
    expect(inQuietHours({ from: '12:00', to: '13:00', timeZone: 'UTC' }, '2026-11-27T12:30:00.000Z')).toBe(true);
    expect(inQuietHours({ from: '12:00', to: '13:00', timeZone: 'UTC' }, '2026-11-27T13:00:00.000Z')).toBe(false);
    expect(inQuietHours({ from: '12:00', to: '12:00', timeZone: 'UTC' }, '2026-11-27T12:00:00.000Z')).toBe(false);
    expect(inQuietHours(null, '2026-11-27T12:00:00.000Z')).toBe(false);
  });

  it('hold the messages due inside them and send one summary when they end', async () => {
    const { advance } = clocked();
    // The clock starts at 10:00 UTC; quiet until 11:00.
    await chatOn(alice, { quiet: { from: '09:00', to: '11:00', timeZone: 'UTC' } });
    const first = (await createJob(s, { ticketKey: 'ABC-1' })).id;
    const second = (await createJob(s, { ticketKey: 'ABC-2' })).id;
    const gone = (await createJob(s, { ticketKey: 'ABC-3' })).id;
    runnerOf(first).toPlanGate();
    const r2 = runnerOf(second);
    r2.toAnalysis();
    r2.ask('Which?');
    runnerOf(gone).toPlanGate();
    await s.notifications.settled();
    // A wait that ended during the quiet hours is not in the summary.
    await alice('POST', `/jobs/${gone}/commands`, { type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@1' });
    advance(45 * MIN);
    await s.notifications.tick();
    expect(s.sent).toEqual([]);

    advance(15 * MIN);
    await s.notifications.tick();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.body.text).toBe('2 jobs needed you during quiet hours');
    expect(JSON.stringify(s.sent[0]!.body.blocks)).toMatch(/ABC-1.*ABC-2/);
    expect(JSON.stringify(s.sent[0]!.body.blocks)).not.toContain('ABC-3');

    // The summary is the first word on those waits: the reminder comes 30 minutes after it, once.
    await s.notifications.tick();
    advance(29 * MIN);
    await s.notifications.tick();
    expect(s.sent).toHaveLength(1);
    advance(MIN);
    await s.notifications.tick();
    expect(s.sent.slice(1).map(x => x.body.text).sort()).toEqual(['Still waiting · ABC-1: Plan approval', 'Still waiting · ABC-2: A question']);
    advance(60 * MIN);
    await s.notifications.tick();
    expect(s.sent).toHaveLength(3);
  });

  it('hold a reminder too, and no reminder is sent when the user turned them off', async () => {
    const { advance } = clocked();
    await chatOn(alice, { quiet: { from: '10:20', to: '11:00', timeZone: 'UTC' } });
    await chatOn(bob(), { scope: 'all', remindAfterMinutes: null }, SLACK.replace('B000', 'BOB'));
    const { id } = await createJob(s);
    runnerOf(id).toPlanGate();
    await s.notifications.settled();
    expect(s.sent).toHaveLength(2);
    advance(40 * MIN);
    await s.notifications.tick();
    expect(s.sent).toHaveLength(2);
    advance(21 * MIN);
    await s.notifications.tick();
    expect(s.sent.slice(2).map(x => x.body.text)).toEqual(['Still waiting · ABC-1: Plan approval']);
  });
});

describe('the control plane started for real', () => {
  it('builds its notifications with the store and fetch it is given, and answers /attention', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'rn-notify-'));
    const configPath = join(dataDir, 'c.json');
    writeFileSync(configPath, JSON.stringify({ dataDir, port: 0 }));
    const token = createToken(configPath, 'user', 'alice', 'test');
    const store = memorySecretStore();
    const calls: string[] = [];
    const server = await start(configPath, { secretStore: store, fetch: (async (url: string) => { calls.push(url); return new Response('ok'); }) as unknown as typeof fetch });
    try {
      const call = (method: string, path: string, body?: unknown) => fetch(server.url + path, {
        method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
      });
      expect(await (await call('GET', '/attention')).json()).toEqual({ attention: [], news: [] });
      await call('PUT', '/me/notifications', { ...DEFAULTS, chat: true });
      expect((await call('PUT', '/me/notifications/webhook', { url: SLACK })).status).toBe(200);
      expect((await call('POST', '/me/notifications/test')).status).toBe(200);
      expect(calls).toEqual([SLACK]);
      expect([...store.values.values()]).toEqual([SLACK]);
    } finally {
      await server.close();
    }
  });
});

/** A stand-in for /usr/bin/security, as in the runner's tests: items in a JSON file beside it, every argument list in argv.log. */
const FAKE_SECURITY = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const dir = path.dirname(process.argv[1]);
const file = path.join(dir, 'items.json');
const items = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const save = all => fs.writeFileSync(file, JSON.stringify(all));
fs.appendFileSync(path.join(dir, 'argv.log'), JSON.stringify(process.argv.slice(2)) + '\\n');
const flag = (args, f) => args[args.indexOf(f) + 1];
function command(args) {
  const all = items();
  const key = flag(args, '-s') + '\\u0000' + flag(args, '-a');
  if (args[0] === 'add-generic-password') { all[key] = flag(args, '-w'); save(all); return 0; }
  if (args[0] === 'find-generic-password') { if (!(key in all)) return 44; process.stdout.write(all[key] + '\\n'); return 0; }
  if (args[0] === 'delete-generic-password') { if (!(key in all)) return 44; delete all[key]; save(all); return 0; }
  return 2;
}
const words = line => (line.match(/"[^"]*"|\\S+/g) || []).map(w => w.replace(/^"|"$/g, ''));
if (process.argv[2] === '-i') {
  let input = '';
  process.stdin.on('data', d => { input += d; });
  process.stdin.on('end', () => { for (const line of input.split('\\n')) if (line.trim()) command(words(line)); });
} else process.exit(command(process.argv.slice(2)));
`;
