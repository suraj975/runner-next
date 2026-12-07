import { describe, it, expect, afterEach } from 'vitest';
import { testServer, createJob, memoryStore, type TestServer } from './helpers.js';
import { RepoStore } from '../src/repos.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const profile = { path: '/tmp/repo', verify: [{ name: 'test', command: 'npm test' }] };

describe('repo routes', () => {
  it('repo routes create, update with revision bump, list and get', async () => {
    s = testServer();
    const created = await s.app.inject({ method: 'POST', url: '/repos', headers: s.user, payload: { name: 'app', profile } });
    expect(created.statusCode).toBe(201);
    const { id } = created.json();
    expect(created.json()).toMatchObject({ name: 'app', profileRevision: 1, profile: { defaultBase: 'main' } });
    const updated = await s.app.inject({ method: 'PUT', url: `/repos/${id}`, headers: s.user, payload: { profile: { ...profile, defaultBase: 'develop' } } });
    expect(updated.json()).toMatchObject({ id, profileRevision: 2, profile: { defaultBase: 'develop' } });
    const list = (await s.app.inject({ method: 'GET', url: '/repos', headers: s.user })).json().repos;
    expect(list.map((r: any) => r.name).sort()).toEqual(['app', 'repo-1']);
    expect((await s.app.inject({ method: 'GET', url: `/repos/${id}`, headers: s.user })).json().profileRevision).toBe(2);
    expect((await s.app.inject({ method: 'GET', url: '/repos/nope', headers: s.user })).statusCode).toBe(404);
  });

  it('a repo may be created with a chosen id, once', async () => {
    s = testServer();
    const a = await s.app.inject({ method: 'POST', url: '/repos', headers: s.user, payload: { id: 'my-api', name: 'api', profile } });
    expect(a.json().id).toBe('my-api');
    const b = await s.app.inject({ method: 'POST', url: '/repos', headers: s.user, payload: { id: 'my-api', name: 'api', profile } });
    expect(b.statusCode).toBe(409);
    expect(b.json().code).toBe('repo_exists');
  });

  it('an invalid profile is 400', async () => {
    s = testServer();
    const res = await s.app.inject({ method: 'POST', url: '/repos', headers: s.user, payload: { name: 'x', profile: { path: 'rel', verify: [] } } });
    expect(res.statusCode).toBe(400);
  });

  it('creating a job for an unknown repo is 409 unknown_repo', async () => {
    s = testServer();
    const { res } = await createJob(s, { repoId: 'missing' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('unknown_repo');
  });

  it('claim returns the repo profile', async () => {
    s = testServer();
    await createJob(s);
    const claim = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } })).json();
    expect(claim.repo).toMatchObject({ id: 'repo-1', name: 'repo-1', profile: { path: '/tmp/repo-1', forbiddenPaths: ['.claude/', '.codex/', '.agents/'] } });
  });

  it('a profile stored before newer fields existed is read back with their defaults', () => {
    const { db } = memoryStore();
    db.prepare('INSERT INTO repos (id, name, profile_json, profile_revision) VALUES (?, ?, ?, 1)')
      .run('old', 'old', JSON.stringify({ path: '/r', defaultBase: 'main', preflight: [], setup: [], verify: [{ name: 't', command: 'true' }] }));
    const repo = new RepoStore(db).get('old')!;
    expect(repo.profile).toMatchObject({ instructionFiles: ['CLAUDE.md', 'AGENTS.md'], repoSkills: [], skillSwitches: {}, trustedPaths: [], dependencyDirs: { paths: [], mode: 'clone' }, reviewGuidelines: 'REVIEW.md' });
  });
});
