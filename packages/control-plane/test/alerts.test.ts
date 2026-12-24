import { describe, it, expect, afterEach } from 'vitest';
import type { JobState } from '@runner-next/core';
import { alertKey, createNotifiers, deriveAlert, registerNotifier, startAlerts, type Alert } from '../src/alerts/index.js';
import { parseConfig } from '../src/config.js';
import { testServer, createJob, type TestServer } from './helpers.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../src/main.js';

const job = (over: Partial<JobState>): JobState => ({
  id: 'j1', ticketKey: 'ABC-1', status: 'running', phase: 'analysis', gate: null, reason: null, pendingQuestionId: null, prUrl: null, ...over,
} as JobState);

describe('deriveAlert', () => {
  it('a gate, a question or a stop needs the operator; done is done; anything else says nothing', () => {
    expect(deriveAlert(job({ status: 'waiting', phase: null, gate: 'plan' }))).toEqual({ kind: 'needs_you', detail: 'The plan is ready for your approval' });
    expect(deriveAlert(job({ status: 'waiting', phase: null, gate: 'push_gate' }))).toEqual({ kind: 'needs_you', detail: 'The verified change is ready to push' });
    expect(deriveAlert(job({ status: 'waiting', phase: 'pr_gate', gate: 'pr_gate' }))).toEqual({ kind: 'needs_you', detail: 'Pushed; mark the job complete when the pull request is merged' });
    expect(deriveAlert(job({ status: 'needs_input', pendingQuestionId: 'q1' }))).toEqual({ kind: 'needs_you', detail: 'The agent asks you a question' });
    expect(deriveAlert(job({ status: 'needs_input', phase: 'verification', reason: 'repeated_failure' }))).toEqual({ kind: 'failed', detail: 'Stopped in verification: repeated failure' });
    expect(deriveAlert(job({ status: 'done', phase: null, prUrl: 'https://github.com/acme/app/pull/7' }))).toEqual({ kind: 'done', detail: 'Done: https://github.com/acme/app/pull/7' });
    expect(deriveAlert(job({ status: 'running' }))).toBeNull();
    expect(deriveAlert(job({ status: 'cancelled' }))).toBeNull();
  });

  it('the key changes only when what the operator sees changes', () => {
    expect(alertKey(job({ status: 'waiting', gate: 'plan' }))).toBe(alertKey(job({ status: 'waiting', gate: 'plan' })));
    expect(alertKey(job({ status: 'waiting', gate: 'plan' }))).not.toBe(alertKey(job({ status: 'waiting', gate: 'push_gate' })));
  });
});

describe('notifiers', () => {
  const alert: Alert = { kind: 'needs_you', jobId: 'j1', ticketKey: 'ABC-1', title: 'Search needs both dates', detail: 'The plan is ready for your approval', url: 'http://mac.local:5173/#/jobs/j1' };
  const recording = () => {
    const calls: Array<{ url: string; body: any }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => { calls.push({ url, body: JSON.parse(String(init.body)) }); return new Response('ok'); }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };

  it('slack posts a message with the ticket, what is needed and a button to the job, to the webhook from the environment', async () => {
    const { calls, fetchImpl } = recording();
    const [t] = createNotifiers([{ type: 'slack', webhookEnv: 'SLACK_WEBHOOK_URL', on: ['needs_you'] }], { env: { SLACK_WEBHOOK_URL: 'https://hooks.slack.test/x' }, fetch: fetchImpl });
    await t!.notifier.send(alert);
    expect(calls[0]!.url).toBe('https://hooks.slack.test/x');
    expect(calls[0]!.body.text).toContain('ABC-1');
    expect(JSON.stringify(calls[0]!.body.blocks)).toContain('The plan is ready for your approval');
    expect(JSON.stringify(calls[0]!.body.blocks)).toContain('http://mac.local:5173/#/jobs/j1');
    expect(t!.on).toEqual(new Set(['needs_you']));
  });

  it('webhook posts the alert as JSON, for anything else', async () => {
    const { calls, fetchImpl } = recording();
    const [t] = createNotifiers([{ type: 'webhook', urlEnv: 'RN_ALERT_URL', on: ['needs_you', 'done'] }], { env: { RN_ALERT_URL: 'https://example.test/hook' }, fetch: fetchImpl });
    await t!.notifier.send(alert);
    expect(calls[0]).toEqual({ url: 'https://example.test/hook', body: alert });
  });

  it('a target whose secret is missing, or of an unknown type, stops the start with its name', () => {
    expect(() => createNotifiers([{ type: 'slack', webhookEnv: 'SLACK_WEBHOOK_URL', on: ['needs_you'] }], { env: {}, fetch })).toThrow(/SLACK_WEBHOOK_URL is not set/);
    expect(() => createNotifiers([{ type: 'pager', on: ['needs_you'] }], { env: {}, fetch })).toThrow(/unknown alert target type "pager"/);
  });

  it('a new kind of target is one registration', async () => {
    const sent: Alert[] = [];
    registerNotifier('memory', () => ({ type: 'memory', send: async a => { sent.push(a); } }));
    const [t] = createNotifiers([{ type: 'memory', on: ['done'] }], { env: {}, fetch });
    await t!.notifier.send(alert);
    expect(sent).toEqual([alert]);
  });

  it('config takes alert targets with their own fields, and checks the kinds', () => {
    const cfg = parseConfig({ dataDir: '/d', alerts: { uiUrl: 'http://mac.local:5173', targets: [{ type: 'slack', webhookEnv: 'X', on: ['needs_you', 'failed'] }] } });
    expect(cfg.alerts!.targets[0]).toEqual({ type: 'slack', webhookEnv: 'X', on: ['needs_you', 'failed'] });
    expect(() => parseConfig({ dataDir: '/d', alerts: { targets: [{ type: 'slack', on: ['everything'] }] } })).toThrow();
  });
});

describe('control plane start with alerts', () => {
  it('refuses to start when a target names a secret that is not set', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'rn-alerts-'));
    const configPath = join(dataDir, 'c.json');
    writeFileSync(configPath, JSON.stringify({ dataDir, port: 0, alerts: { targets: [{ type: 'slack', webhookEnv: 'SLACK_WEBHOOK_URL', on: ['needs_you'] }] } }));
    await expect(start(configPath, { env: {} })).rejects.toThrow(/SLACK_WEBHOOK_URL is not set/);
  });
});

describe('startAlerts', () => {
  let s: TestServer;
  afterEach(async () => { await s?.app.close(); });

  it('sends one alert when a job stops for the operator, to each target that wants that kind, and never fails the job', async () => {
    s = testServer();
    const got: Array<[string, Alert]> = [];
    const { id } = await createJob(s);
    const stop = startAlerts({
      bus: s.bus, store: s.store, uiUrl: 'http://mac.local:5173', log: () => {}, retryMs: 0,
      targets: [
        { notifier: { type: 'a', send: async a => { got.push(['a', a]); } }, on: new Set(['failed']) },
        { notifier: { type: 'b', send: async a => { got.push(['b', a]); } }, on: new Set(['done']) },
        { notifier: { type: 'broken', send: async () => { throw new Error('down'); } }, on: new Set(['failed']) },
      ],
    });
    await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: {} } });
    const claim = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } })).json();
    const res = await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/report`, headers: s.runner, payload: { generation: claim.generation, phaseRunId: null, events: [{ type: 'preflight.failed', check: 'node', output: 'v20' }] } });
    expect(res.statusCode).toBe(200);
    await new Promise(r => setTimeout(r, 20));
    expect(got).toEqual([['a', { kind: 'failed', jobId: id, ticketKey: 'ABC-1', title: 'Fix the header', detail: 'Stopped in analysis: preflight failed', url: `http://mac.local:5173/#/jobs/${id}` }]]);
    stop();
  });
});
