import { describe, it, expect, afterEach } from 'vitest';
import { vi } from 'vitest';
import { createJob, testServer, type TestServer } from './helpers.js';
import { TrackerError, type Tracker } from '../src/jira/tracker.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const hello = (repoWeb?: unknown) => s.app.inject({ method: 'POST', url: '/runner/hello', headers: s.runner, payload: { name: 'mac', repoIds: ['repo-1'], capabilities: [], toolchain: {}, ...(repoWeb ? { repoWeb } : {}) } });
const links = async (id: string) => (await s.app.inject({ method: 'GET', url: `/jobs/${id}`, headers: s.user })).json().links;

describe('the links a job page builds from (plan 46)', () => {
  it('has none before Jira is connected or a runner reports the repo', async () => {
    s = testServer();
    const { id } = await createJob(s, { ticketKey: 'EST-3811', ticketText: 'a task' });
    expect(await links(id)).toEqual({ jira: null, projects: [], code: null, rules: [], jobProjects: ['EST'], tickets: {} });
  });

  it('has the Jira site, the projects of tickets read from Jira, and the repo address a runner reported', async () => {
    s = testServer();
    await s.app.inject({ method: 'PUT', url: '/connections/jira/site', headers: s.user, payload: { baseUrl: 'https://acme.atlassian.net/', email: 'ops@example.com' } });
    const { id } = await createJob(s, { ticketKey: 'EST-3811', ticketText: 'a task' });
    expect((await hello({ 'repo-1': { provider: 'azure-devops', web: 'https://dev.azure.com/acme/Refunds/_git/admin' } })).statusCode).toBe(200);
    expect(await links(id)).toEqual({
      jira: 'https://acme.atlassian.net', projects: [],
      code: { provider: 'azure-devops', web: 'https://dev.azure.com/acme/Refunds/_git/admin' }, rules: [], jobProjects: ['EST'], tickets: {},
    });
  });

  it('a task that is not in Jira does not make its key a Jira link (plan 50)', async () => {
    const tracker: Tracker = {
      fetchTicket: vi.fn(async (key: string) => {
        if (key !== 'EST-3811') throw new TrackerError('ticket_not_found', `Jira has no ${key}`);
        return { key, url: '', summary: 's', type: 'Story', status: 'To Do', priority: null, labels: [], featureType: null, description: '', acceptanceCriteria: '', comments: [], parent: null, siblings: [], children: [], moreChildren: [], attachments: [] };
      }),
      download: vi.fn(),
    } as unknown as Tracker;
    s = testServer({ tracker });
    const { id } = await createJob(s, { ticketKey: 'EST-3811' });
    expect((await createJob(s, { ticketKey: 'MANUAL-60', ticketText: 'fix sum' })).res.statusCode).toBe(201);
    expect((await links(id)).projects).toEqual(['EST']);
  });

  it('refuses a repo address that is not an https address', async () => {
    s = testServer();
    expect((await hello({ 'repo-1': { provider: 'github', web: 'javascript:alert(1)' } })).statusCode).toBe(400);
  });

  it('has the key projects of every job here, so a task not in Jira links to its job (plan 51)', async () => {
    s = testServer();
    const { id } = await createJob(s, { ticketKey: 'MANUAL-60', ticketText: 'fix sum' });
    await createJob(s, { ticketKey: 'EST-1', ticketText: 'a task' });
    expect((await links(id)).jobProjects).toEqual(['EST', 'MANUAL']);
  });
});

const put = (rules: unknown) => s.app.inject({ method: 'PUT', url: '/settings/link-rules', headers: s.user, payload: { rules } });
const incident = { name: 'Incidents', pattern: 'INC{number}', url: 'https://desk.example.com/incident/{number}' };
const wiki = { name: 'Confluence', pattern: 'CONF-{id}', url: 'https://wiki.example.com/pages/{id}' };

describe('link rules (plan 51)', () => {
  it('saves the list in order, says who changed it, and gives it to every job page', async () => {
    s = testServer();
    expect((await s.app.inject({ method: 'GET', url: '/settings/link-rules', headers: s.user })).json()).toEqual({ rules: [], updatedBy: null, updatedAt: null });
    expect((await put([wiki, incident])).statusCode).toBe(200);
    const read = (await s.app.inject({ method: 'GET', url: '/settings/link-rules', headers: s.user })).json();
    expect(read.rules).toEqual([wiki, incident]);
    expect(read.updatedBy).toBeTruthy();
    const { id } = await createJob(s, { ticketKey: 'EST-1', ticketText: 'a task' });
    expect((await links(id)).rules).toEqual([wiki, incident]);
    expect((await put([incident])).statusCode).toBe(200);
    expect((await links(id)).rules).toEqual([incident]);
  });

  it('refuses a bad rule with invalid_link_rule and the reason, and keeps the old list', async () => {
    s = testServer();
    await put([incident]);
    const res = await put([wiki, { ...incident, url: 'http://desk.example.com/{number}' }]);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'invalid_link_rule' });
    expect(res.json().message ?? res.json().error).toMatch(/https:\/\//);
    expect((await s.app.inject({ method: 'GET', url: '/settings/link-rules', headers: s.user })).json().rules).toEqual([incident]);
    expect((await put([{ name: 'x' }])).json()).toMatchObject({ code: 'invalid_link_rule' });
  });
});

describe('jobs by key (plan 51)', () => {
  it('lists the jobs with a key', async () => {
    s = testServer();
    const a = await createJob(s, { ticketKey: 'MANUAL-3', ticketText: 'one' });
    const b = await createJob(s, { ticketKey: 'MANUAL-3', ticketText: 'again' });
    await createJob(s, { ticketKey: 'MANUAL-30', ticketText: 'other' });
    const jobs = (await s.app.inject({ method: 'GET', url: '/jobs?ticketKey=MANUAL-3', headers: s.user })).json().jobs as Array<{ id: string }>;
    expect(jobs.map(j => j.id).sort()).toEqual([a.id, b.id].sort());
  });
});
