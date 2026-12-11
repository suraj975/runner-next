import { describe, it, expect, afterEach } from 'vitest';
import { createJob, testServer, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const hello = (repoWeb?: unknown) => s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: {}, ...(repoWeb ? { repoWeb } : {}) } });
const links = async (id: string) => (await s.app.inject({ method: 'GET', url: `/jobs/${id}`, headers: s.user })).json().links;

describe('the links a job page builds from (plan 46)', () => {
  it('has none before Jira is connected or a runner reports the repo', async () => {
    s = testServer();
    const { id } = await createJob(s, { ticketKey: 'EST-3811' });
    expect(await links(id)).toEqual({ jira: null, projects: ['EST'], code: null });
  });

  it('has the Jira site, the projects of the jobs, and the repo address a runner reported', async () => {
    s = testServer();
    await s.app.inject({ method: 'PUT', url: '/connections/jira/site', headers: s.user, payload: { baseUrl: 'https://acme.atlassian.net/', email: 'ops@example.com' } });
    const { id } = await createJob(s, { ticketKey: 'EST-3811' });
    await createJob(s, { ticketKey: 'MUL-7' });
    expect((await hello({ 'repo-1': { provider: 'azure-devops', web: 'https://dev.azure.com/acme/Refunds/_git/admin' } })).statusCode).toBe(200);
    expect(await links(id)).toEqual({
      jira: 'https://acme.atlassian.net', projects: ['EST', 'MUL'],
      code: { provider: 'azure-devops', web: 'https://dev.azure.com/acme/Refunds/_git/admin' },
    });
  });

  it('refuses a repo address that is not an https address', async () => {
    s = testServer();
    expect((await hello({ 'repo-1': { provider: 'github', web: 'javascript:alert(1)' } })).statusCode).toBe(400);
  });
});
