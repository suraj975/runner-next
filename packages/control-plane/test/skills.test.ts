import { describe, it, expect, afterEach } from 'vitest';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const md = (name: string, body: string, phases = '[implementation, fix]', def = 'true') =>
  `---\nname: ${name}\ndescription: ${name} skill\nphases: ${phases}\ndefault: ${def}\n---\n${body}\n`;

const bundled = (name: string, content: string) => ({ name, description: `${name} skill`, phases: ['implementation'], default: true, content, path: `/skills/${name}/SKILL.md`, source: 'bundled' });

async function hello() {
  const res = await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: {
    name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: {}, skills: [bundled('tdd', 'BUNDLED TDD'), bundled('plan', 'PLAN')],
  } });
  expect(res.statusCode).toBe(200);
}

describe('skill library', () => {
  it('lists the runner\'s skills; a library save overrides one by name and a delete restores it', async () => {
    s = testServer();
    await hello();
    const list = async () => (await s.app.inject({ method: 'GET', url: '/skills', headers: s.user })).json();
    expect((await list()).effective.map((x: { name: string; source: string }) => `${x.name}:${x.source}`)).toEqual(['plan:bundled', 'tdd:bundled']);

    const put = await s.app.inject({ method: 'PUT', url: '/skills/tdd', headers: s.user, payload: { markdown: md('tdd', 'OUR TDD') } });
    expect(put.statusCode).toBe(200);
    const after = await list();
    expect(after.effective.find((x: { name: string }) => x.name === 'tdd')).toMatchObject({ source: 'library', content: 'OUR TDD\n' });
    expect(after.library).toEqual(['tdd']);

    const runnerView = await s.app.inject({ method: 'GET', url: '/runner/skills', headers: s.runner });
    expect(runnerView.json().skills.map((x: { name: string; source: string }) => [x.name, x.source])).toEqual([['tdd', 'library']]);

    expect((await s.app.inject({ method: 'DELETE', url: '/skills/tdd', headers: s.user })).statusCode).toBe(200);
    expect((await list()).effective.find((x: { name: string }) => x.name === 'tdd')).toMatchObject({ source: 'bundled', content: 'BUNDLED TDD' });
    const one = (await s.app.inject({ method: 'GET', url: '/skills/tdd', headers: s.user })).json();
    expect(one.history.map((h: { revision: number; deleted: boolean; actor: string }) => [h.revision, h.deleted, h.actor])).toEqual([[2, true, 'alice'], [1, false, 'alice']]);
  });

  it('a new skill can be added, and invalid uploads are refused with invalid_skill', async () => {
    s = testServer();
    const ok = await s.app.inject({ method: 'PUT', url: '/skills/api-contracts', headers: s.user, payload: { markdown: md('api-contracts', 'Check DTOs.', '[review]', 'false') } });
    expect(ok.json().skill).toMatchObject({ name: 'api-contracts', phases: ['review'], default: false, source: 'library' });
    const noPhases = await s.app.inject({ method: 'PUT', url: '/skills/x', headers: s.user, payload: { markdown: '---\nname: x\ndescription: d\n---\nbody' } });
    expect(noPhases.statusCode).toBe(400);
    expect(noPhases.json()).toMatchObject({ code: 'invalid_skill', message: expect.stringContaining('phases') });
    const mismatch = await s.app.inject({ method: 'PUT', url: '/skills/y', headers: s.user, payload: { markdown: md('z', 'b') } });
    expect(mismatch.json().code).toBe('invalid_skill');
    expect((await s.app.inject({ method: 'DELETE', url: '/skills/nope', headers: s.user })).json().code).toBe('skill_not_found');
    expect((await s.app.inject({ method: 'PUT', url: '/skills/x', headers: s.runner, payload: { markdown: md('x', 'b') } })).statusCode).toBe(403);
  });
});

describe('job worktree location', () => {
  it('the job view says where the claiming runner keeps the job\'s working copy', async () => {
    s = testServer();
    await s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'my-mac', repoIds: ['repo-1'], capabilities: [], toolchain: {}, dataDir: '/Users/me/.runner-next/' } });
    const { id } = await createJob(s);
    expect((await s.app.inject({ method: 'GET', url: `/jobs/${id}`, headers: s.user })).json().worktree).toBeNull();
    await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } });
    expect((await s.app.inject({ method: 'GET', url: `/jobs/${id}`, headers: s.user })).json().worktree).toEqual({ runner: 'my-mac', path: `/Users/me/.runner-next/jobs/${id}/worktree` });
  });
});
