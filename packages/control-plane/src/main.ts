#!/usr/bin/env node
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { REDUCER_VERSION } from '@runner-next/core';
import { loadConfig } from './config.js';
import { openDb, migrate } from './db.js';
import { EventStore } from './store.js';
import { LeaseStore } from './leases.js';
import { createDispatcher } from './dispatch.js';
import { TokenStore } from './auth.js';
import { EventBus } from './sse.js';
import { buildServer } from './http.js';
import { registerRunnerRoutes } from './runner-api.js';
import { jiraFollowers } from './connectors.js';
import { McpServerStore } from './mcp-servers.js';
import { RepoStore } from './repos.js';
import { RunnerSecrets } from './secrets.js';
import { createSecretStore, type SecretStore } from '@runner-next/providers/secret-store';
import { Notifications } from './notifications.js';
import { Lessons } from './lessons.js';
import { LessonLooks } from './lesson-looks.js';
import { createNotifiers, startAlerts } from './alerts/index.js';
import { TicketTools } from './tickets/tools.js';
import { JiraConnection } from './jira/connection.js';
import { PENDING_UPLOAD_TTL_MS, UploadStore } from './uploads.js';

export interface StartOptions {
  clock?: () => string;
  env?: Record<string, string | undefined>;
  trace?: (step: string) => void;
  /** Where chat webhook addresses are kept; the default is this machine's keychain or a 0600 file in the data directory. */
  secretStore?: SecretStore;
  fetch?: typeof fetch;
}

export interface RunningServer {
  url: string;
  close(): Promise<void>;
  sweepNow(): number;
}

function openData(configPath: string) {
  const config = loadConfig(configPath);
  mkdirSync(config.dataDir, { recursive: true });
  const db = openDb(join(config.dataDir, 'runner-next.db'));
  return { config, db };
}

export async function start(configPath: string, opts: StartOptions = {}): Promise<RunningServer> {
  const trace = opts.trace ?? (() => {});
  const clock = opts.clock ?? (() => new Date().toISOString());
  const { config, db } = openData(configPath);
  trace('db_opened');
  migrate(db);
  const store = new EventStore(db);
  store.refreshProjections(REDUCER_VERSION);
  trace('migrated');

  const leases = new LeaseStore(db, { ttlMs: config.leaseTtlSeconds * 1000 });
  const bus = new EventBus();
  const repos = new RepoStore(db);
  const secretStore = opts.secretStore ?? createSecretStore({ platform: process.platform, dataDir: config.dataDir, runnerName: 'control-plane' });
  const notifications = new Notifications({ db, store, clock, fetch: opts.fetch ?? fetch, log: line => console.error(line), secrets: secretStore });
  const looks = new LessonLooks(db, store, new Lessons(db, repos), repos);
  const dispatcher = createDispatcher({
    store, leases, clock, onEvents: (id, events) => bus.publish(id, events), browserCheck: id => repos.get(id)?.profile.browserCheck ?? null,
    onChange: (before, after) => { notifications.jobChanged(before, after); looks.jobChanged(before, after, clock()); },
  });
  const tokens = new TokenStore(db);
  const jira = new JiraConnection({ db, config: config.jira, secrets: secretStore, env: opts.env ?? process.env, fetch: opts.fetch ?? fetch, clock });
  const tickets = new TicketTools({ jira, jiraUrl: () => jira.baseUrl(), secrets: secretStore, fetch: opts.fetch ?? fetch });
  const secrets = new RunnerSecrets(db, clock);
  const app = buildServer({ dispatcher, store, tokens, bus, config, newId: randomUUID, leases, db, tickets, jira, secrets, notifications });
  registerRunnerRoutes(app, {
    dispatcher, store, leases, tokens, bus, clock, config, db, tickets, secrets, fetch: opts.fetch ?? fetch,
    onHello: jiraFollowers({ jira, servers: new McpServerStore(db), secrets, store, clock }).greeted,
  });

  const env = opts.env ?? process.env;
  const alertTargets = config.alerts ? createNotifiers(config.alerts.targets, { env, fetch }) : [];

  const url = await app.listen({ port: config.port, host: config.host });
  trace('listening');
  const stopAlerts = alertTargets.length
    ? startAlerts({ bus, store, targets: alertTargets, uiUrl: config.alerts?.uiUrl ?? null, log: line => console.error(line) })
    : () => {};
  const uploads = new UploadStore(db);
  const removeStaleUploads = () => uploads.removeStalePending(new Date(Date.parse(clock()) - PENDING_UPLOAD_TTL_MS).toISOString());
  removeStaleUploads();
  const sweep = setInterval(() => { dispatcher.sweepExpiredLeases(); removeStaleUploads(); }, 15_000);
  const notify = setInterval(() => { void notifications.tick().catch(e => console.error(`notification: ${e instanceof Error ? e.message : String(e)}`)); }, 60_000);
  trace('sweep_scheduled');

  return {
    url,
    sweepNow: () => dispatcher.sweepExpiredLeases(),
    async close() {
      clearInterval(sweep);
      clearInterval(notify);
      stopAlerts();
      await app.close();
      db.close();
    },
  };
}

export function createToken(configPath: string, kind: 'user' | 'runner', subject: string, label: string): string {
  const { db } = openData(configPath);
  try {
    migrate(db);
    return new TokenStore(db).create(kind, subject, label);
  } finally {
    db.close();
  }
}

/** A one-time sign-in link code for `subject`, for the start script. */
export function createSignInCode(configPath: string, subject: string): string {
  const { db } = openData(configPath);
  try {
    migrate(db);
    return new TokenStore(db).createSignInCode(subject, new Date());
  } finally {
    db.close();
  }
}

const USAGE = `usage:
  runner-next-control-plane --config <path>
  runner-next-control-plane --config <path> create-token <user|runner> <subject> [label]
  runner-next-control-plane --config <path> sign-in-code <subject>`;

async function cli(argv: string[]): Promise<void> {
  const i = argv.indexOf('--config');
  const configPath = i >= 0 ? argv[i + 1] : undefined;
  if (!configPath) throw new Error(USAGE);
  const rest = argv.filter((_, j) => j !== i && j !== i + 1);
  if (rest[0] === 'create-token') {
    const [, kind, subject, label] = rest;
    if ((kind !== 'user' && kind !== 'runner') || !subject) throw new Error(USAGE);
    process.stdout.write(createToken(configPath, kind, subject, label ?? subject) + '\n');
    return;
  }
  if (rest[0] === 'sign-in-code') {
    if (!rest[1]) throw new Error(USAGE);
    process.stdout.write(createSignInCode(configPath, rest[1]) + '\n');
    return;
  }
  if (rest.length > 0) throw new Error(USAGE);
  const server = await start(configPath);
  process.stdout.write(`runner-next control plane listening on ${server.url}\n`);
  const stop = () => { server.close().then(() => process.exit(0)); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  cli(process.argv.slice(2)).catch(err => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
