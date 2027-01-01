import { openDb, migrate } from '../src/db.js';
import { EventStore } from '../src/store.js';

export function memoryStore() {
  const db = openDb(':memory:');
  migrate(db);
  return { db, store: new EventStore(db) };
}

import { randomUUID } from 'node:crypto';
import type { JobId } from '@runner-next/core';
import { LeaseStore } from '../src/leases.js';
import { createDispatcher } from '../src/dispatch.js';
import { TokenStore } from '../src/auth.js';
import { EventBus } from '../src/sse.js';
import { buildServer } from '../src/http.js';
import { parseConfig } from '../src/config.js';
import { registerRunnerRoutes } from '../src/runner-api.js';
import { jiraFollowers } from '../src/connectors.js';
import { McpServerStore } from '../src/mcp-servers.js';
import { RepoStore } from '../src/repos.js';
import { RunnerSecrets } from '../src/secrets.js';
import { Notifications } from '../src/notifications.js';
import { Lessons } from '../src/lessons.js';
import { LessonLooks } from '../src/lesson-looks.js';
import type { SecretStore } from '@runner-next/providers/secret-store';
import type { Tracker, TrackerSource } from '../src/jira/tracker.js';
import { TicketTools } from '../src/tickets/tools.js';
import { JiraConnection } from '../src/jira/connection.js';

/** A secret store in memory, for a control plane under test; the real ones are the keychain and a file. */
export function memorySecretStore(): SecretStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    names: async () => [...values.keys()].sort(),
    get: async name => values.get(name) ?? null,
    set: async (name, value) => { values.set(name, value); },
    delete: async name => { values.delete(name); },
  };
}

export interface SentRequest { url: string; body: any }

export function testServer(opts: { now?: () => string; tracker?: Tracker; fetch?: typeof fetch; secretStore?: SecretStore; env?: Record<string, string>; config?: Record<string, unknown> } = {}) {
  const { db, store } = memoryStore();
  let t = Date.parse('2026-01-01T00:00:00.000Z');
  const clock = opts.now ?? (() => new Date(t++).toISOString());
  const leases = new LeaseStore(db, { ttlMs: 90_000 });
  const bus = new EventBus();
  const sent: SentRequest[] = [];
  const logLines: string[] = [];
  const recordingFetch = (async (url: string, init: RequestInit) => { sent.push({ url, body: JSON.parse(String(init.body)) }); return new Response('ok'); }) as unknown as typeof fetch;
  const secretStore = opts.secretStore ?? memorySecretStore();
  const notifications = new Notifications({ db, store, clock, fetch: opts.fetch ?? recordingFetch, secrets: secretStore, log: line => logLines.push(line) });
  const looks = new LessonLooks(db, store, new Lessons(db, new RepoStore(db)), new RepoStore(db));
  const dispatcher = createDispatcher({
    store, leases, clock, onEvents: (id, evs) => bus.publish(id, evs), browserCheck: id => new RepoStore(db).get(id)?.profile.browserCheck ?? null,
    onChange: (before, after) => { notifications.jobChanged(before, after); looks.jobChanged(before, after, clock()); },
  });
  const tokens = new TokenStore(db);
  const config = parseConfig({ dataDir: '/tmp/rn-test', ...opts.config });
  const jira = new JiraConnection({ db, config: config.jira, secrets: secretStore, env: opts.env ?? {}, fetch: opts.fetch ?? recordingFetch, clock });
  const tracker: TrackerSource = opts.tracker ? { current: async () => opts.tracker! } : jira;
  const tickets = new TicketTools({ jira: tracker, jiraUrl: () => jira.baseUrl(), secrets: secretStore, fetch: opts.fetch ?? recordingFetch });
  const secrets = new RunnerSecrets(db, clock);
  const app = buildServer({ dispatcher, store, tokens, bus, config, newId: randomUUID, leases, db, tickets, jira, secrets, notifications });
  registerRunnerRoutes(app, {
    dispatcher, store, leases, tokens, bus, clock, config, db, tickets, secrets, fetch: opts.fetch ?? recordingFetch,
    onHello: jiraFollowers({ jira, servers: new McpServerStore(db), secrets, store, clock }).greeted,
  });
  new RepoStore(db).create({ id: 'repo-1', name: 'repo-1', profile: { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }] } });
  const userToken = tokens.create('user', 'alice', 'test');
  const runnerToken = tokens.create('runner', 'runner-1', 'test');
  const auth = (token: string) => ({ authorization: `Bearer ${token}` });
  return { app, db, store, jira, secrets, notifications, sent, logLines, secretStore, leases, bus, dispatcher, tokens, userToken, runnerToken, auth, user: auth(userToken), runner: auth(runnerToken) };
}

export type TestServer = ReturnType<typeof testServer>;

export async function createJob(s: TestServer, body: Record<string, unknown> = {}) {
  const res = await s.app.inject({ method: 'POST', url: '/jobs', headers: s.user, payload: { ticketKey: 'ABC-1', repoId: 'repo-1', templateId: 'standard', ticketText: 'Fix the header', ...body } });
  return { res, id: res.json().job?.id as JobId };
}
