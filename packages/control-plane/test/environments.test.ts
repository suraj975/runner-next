import { describe, it, expect, afterEach } from 'vitest';
import { RepoStore } from '../src/repos.js';
import { migrate } from '../src/db.js';
import { testServer, createJob, memoryStore, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const environments = [
  { name: 'UAT', apps: [{ name: 'admin', command: 'npm run admin:uat', port: 5055 }, { name: 'portal', command: 'npm run portal:uat', port: 5056, changedPaths: ['apps/portal/'] }] },
  { name: 'Dev', apps: [{ name: 'admin', command: 'npm run admin:dev', port: 5055 }] },
];

function withEnvironments() {
  s = testServer();
  new RepoStore(s.db).update('repo-1', { path: '/tmp/repo-1', verify: [{ name: 'test', command: 'true' }], environments, defaultEnvironment: 'UAT' });
}

describe('environments', () => {
  it('a job is created in a named environment and from a named branch; an unknown environment is refused', async () => {
    withEnvironments();
    const { res } = await createJob(s, { config: { environment: 'Dev' }, baseBranch: 'release/29' });
    expect(res.statusCode).toBe(201);
    expect(res.json().job).toMatchObject({ baseBranch: 'release/29', config: { environment: 'Dev' } });
    const bad = await createJob(s, { config: { environment: 'Prod' } });
    expect(bad.res.statusCode).toBe(409);
    expect(bad.res.json()).toMatchObject({ code: 'unknown_environment', message: expect.stringContaining('UAT, Dev') });
  });

  it('switching to an unknown environment is refused; a known one is accepted', async () => {
    withEnvironments();
    const { id } = await createJob(s);
    const post = (config: unknown) => s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'configure', config } });
    expect((await post({ environment: 'Prod' })).json().code).toBe('unknown_environment');
    expect((await post({ environment: 'Dev' })).json().job.config.environment).toBe('Dev');
  });

  it('the runner inbox carries the job\'s environment, else the repo default', async () => {
    withEnvironments();
    const { id } = await createJob(s);
    const { generation } = s.dispatcher.claimNext('runner-1', ['repo-1'])!;
    const inbox = async () => (await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/inbox?generation=${generation}`, headers: s.runner })).json();
    expect((await inbox()).preview).toEqual({ name: 'UAT', apps: [
      { name: 'admin', command: 'npm run admin:uat', port: 5055, path: '/', startTimeoutSeconds: 120, changedPaths: [] },
      { name: 'portal', command: 'npm run portal:uat', port: 5056, path: '/', startTimeoutSeconds: 120, changedPaths: ['apps/portal/'] },
    ], sites: [], browserCheck: 'automatic' });
    s.dispatcher.operator(id, { type: 'configure', config: { environment: 'Dev' } }, { kind: 'user', id: 'alice' });
    expect((await inbox()).preview).toMatchObject({ name: 'Dev', apps: [{ name: 'admin', command: 'npm run admin:dev' }] });
  });

  it('a preview command without an app means the environment\'s first app; an unknown app is refused by name', async () => {
    withEnvironments();
    const { id } = await createJob(s);
    const g = s.dispatcher.claimNext('runner-1', ['repo-1'])!.generation;
    const runner = { kind: 'runner' as const, id: 'runner-1' };
    s.dispatcher.runner(id, { type: 'report', generation: g, phaseRunId: null, events: [{ type: 'preflight.passed', baseCommit: 'b', branch: 'x' }] as never }, runner);
    s.dispatcher.runner(id, { type: 'startPhase', generation: g, phaseId: 'analysis', phaseRunId: 'p1' as never }, runner);
    s.dispatcher.runner(id, { type: 'report', generation: g, phaseRunId: 'p1' as never, events: [{ type: 'phase.output_submitted', output: 'plan', content: '{"summary":"s"}' }, { type: 'phase.succeeded', phaseId: 'analysis' }] as never }, runner);
    const post = async (payload: unknown) => (await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload })).json();
    expect((await post({ type: 'previewStop' })).code).toBe('not_allowed_in_status');
    expect(Object.keys((await post({ type: 'previewStart' })).job.previews)).toEqual(['admin']);
    expect(Object.keys((await post({ type: 'previewStart', app: 'portal' })).job.previews)).toEqual(['admin', 'portal']);
    expect(await post({ type: 'previewStart', app: 'gov' })).toMatchObject({ code: 'preview_app_unknown', message: expect.stringContaining('admin, portal') });
    expect(Object.keys((await post({ type: 'previewStop' })).job.previews)).toEqual(['portal']);
    expect((await post({ type: 'previewStop', app: 'portal' })).job.previews).toEqual({});
  });

  it('a repo without environments cannot start a preview', async () => {
    s = testServer();
    const { id } = await createJob(s);
    const res = await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'previewStart' } });
    expect(res.json().code).toBe('preview_not_configured');
  });

  it('migration 012 turns a saved preview into one environment', () => {
    const { db } = memoryStore();
    db.prepare("DELETE FROM schema_migrations WHERE name IN ('012_environments.sql', '018_environment_apps.sql')").run();
    db.prepare("INSERT INTO repos (id, name, profile_json, profile_revision) VALUES ('old', 'old', ?, 3)")
      .run(JSON.stringify({ path: '/r', verify: [{ name: 't', command: 'true' }], preview: { command: 'pnpm portal:dev', port: 5056, path: '/', startTimeoutSeconds: 180 } }));
    migrate(db);
    const profile = new RepoStore(db).get('old')!.profile;
    expect(profile.environments).toEqual([{ name: 'Default', apps: [{ name: 'app', command: 'pnpm portal:dev', port: 5056, path: '/', startTimeoutSeconds: 180, changedPaths: [] }], sites: [], browserCheck: 'automatic' }]);
    expect(profile.defaultEnvironment).toBe('Default');
    expect((profile as unknown as Record<string, unknown>).preview).toBeUndefined();
  });

  it('migration 018 moves each environment\'s command and port into one app named "app"', () => {
    const { db } = memoryStore();
    db.prepare("DELETE FROM schema_migrations WHERE name = '018_environment_apps.sql'").run();
    const old = { path: '/r', verify: [{ name: 't', command: 'true' }], defaultEnvironment: 'Dev', environments: [
      { name: 'UAT', command: 'pnpm admin:uat', port: 5055, path: '/en', startTimeoutSeconds: 240 },
      { name: 'Dev', command: 'pnpm admin:dev', port: 5055 },
    ] };
    const insert = db.prepare('INSERT INTO repos (id, name, profile_json, profile_revision) VALUES (?, ?, ?, 3)');
    insert.run('old', 'old', JSON.stringify(old));
    insert.run('none', 'none', JSON.stringify({ path: '/n', verify: old.verify }));
    insert.run('empty', 'empty', JSON.stringify({ path: '/e', verify: old.verify, environments: [] }));
    migrate(db);
    const repos = new RepoStore(db);
    expect(repos.get('old')!.profile).toMatchObject({ path: '/r', defaultEnvironment: 'Dev', environments: [
      { name: 'UAT', apps: [{ name: 'app', command: 'pnpm admin:uat', port: 5055, path: '/en', startTimeoutSeconds: 240, changedPaths: [] }] },
      { name: 'Dev', apps: [{ name: 'app', command: 'pnpm admin:dev', port: 5055, path: '/', startTimeoutSeconds: 180, changedPaths: [] }] },
    ] });
    const stored = JSON.parse((db.prepare("SELECT profile_json FROM repos WHERE id = 'old'").get() as { profile_json: string }).profile_json);
    expect(Object.keys(stored.environments[0])).toEqual(['name', 'apps']);
    expect(repos.get('none')!.profile.environments).toEqual([]);
    expect(repos.get('empty')!.profile.environments).toEqual([]);
  });
});
