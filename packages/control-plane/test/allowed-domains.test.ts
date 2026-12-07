import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { testServer, createJob, type TestServer } from './helpers.js';
import { RepoStore } from '../src/repos.js';
import { AllowedDomains } from '../src/allowed-domains.js';

let s: TestServer;
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await s?.app.close();
});

const URL_ = '/settings/allowed-domains';
const add = (payload: Record<string, unknown>, headers = s.user) => s.app.inject({ method: 'POST', url: URL_, headers, payload });
const remove = (payload: Record<string, unknown>, headers = s.user) => s.app.inject({ method: 'DELETE', url: URL_, headers, payload });
const list = async () => (await s.app.inject({ method: 'GET', url: URL_, headers: s.user })).json();
const repo = () => new RepoStore(s.db).require('repo-1');
const profile = { path: '/tmp/repo-2', verify: [{ name: 'test', command: 'true' }] };

describe('allowed domains', () => {
  it('starts empty; a domain added without a repo is allowed in all repos, with who added it and when', async () => {
    s = testServer();
    expect(await list()).toEqual({ shared: [], repos: [{ repoId: 'repo-1', hosts: [] }] });

    const res = await add({ host: 'Learn.Microsoft.com' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ host: 'learn.microsoft.com', repoId: null });
    const after = await list();
    expect(after.shared).toEqual([{ host: 'learn.microsoft.com', addedBy: 'alice', addedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) }]);
    expect(repo().profileRevision).toBe(1);
  });

  it('a domain added for one repo goes into that repo\'s profile as a new revision', async () => {
    s = testServer();
    const res = await add({ host: 'pkgs.dev.azure.com', repoId: 'repo-1' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ host: 'pkgs.dev.azure.com', repoId: 'repo-1' });
    expect(repo()).toMatchObject({ profileRevision: 2, profile: { network: { allowedDomains: ['pkgs.dev.azure.com'] } } });
    expect(await list()).toEqual({ shared: [], repos: [{ repoId: 'repo-1', hosts: ['pkgs.dev.azure.com'] }] });
  });

  it('refuses what is not a domain with domain_invalid and the words to show', async () => {
    s = testServer();
    const res = await add({ host: 'https://learn.microsoft.com/docs' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'domain_invalid', message: 'give the host name only: learn.microsoft.com' });
    expect((await add({ host: '*.com' })).json()).toEqual({ code: 'domain_invalid', message: 'name the site, or a wildcard under one name: *.example.com' });
    expect((await add({ host: 'localhost', repoId: 'repo-1' })).json().code).toBe('domain_invalid');
    expect((await list()).shared).toEqual([]);
  });

  it('refuses a domain already allowed in that scope, or in all repos, with domain_exists', async () => {
    s = testServer();
    await add({ host: 'nodejs.org' });
    const again = await add({ host: 'NODEJS.org' });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('domain_exists');
    expect((await add({ host: 'nodejs.org', repoId: 'repo-1' })).json()).toMatchObject({ code: 'domain_exists', message: 'nodejs.org is already allowed in all repos' });

    await add({ host: 'pypi.org', repoId: 'repo-1' });
    expect((await add({ host: 'pypi.org', repoId: 'repo-1' })).json()).toMatchObject({ code: 'domain_exists', message: 'pypi.org is already allowed in repo-1' });
    expect(repo().profileRevision).toBe(2);
    // One repo's own entry does not stop the domain being allowed everywhere.
    expect((await add({ host: 'pypi.org' })).statusCode).toBe(201);
  });

  it('removes in both scopes, and domain_not_found when it is not there', async () => {
    s = testServer();
    await add({ host: 'nodejs.org' });
    await add({ host: 'pypi.org', repoId: 'repo-1' });

    expect((await remove({ host: 'pypi.org' })).json().code).toBe('domain_not_found');
    expect((await remove({ host: 'nodejs.org', repoId: 'repo-1' })).json().code).toBe('domain_not_found');
    const missing = await remove({ host: 'example.com' });
    expect(missing.statusCode).toBe(404);

    expect((await remove({ host: 'nodejs.org' })).json()).toEqual({ removed: 'nodejs.org', repoId: null, stillAllowedIn: [] });
    expect((await remove({ host: 'pypi.org', repoId: 'repo-1' })).json()).toEqual({ removed: 'pypi.org', repoId: 'repo-1', stillAllowedIn: [] });
    expect(repo()).toMatchObject({ profileRevision: 3, profile: { network: { allowedDomains: [] } } });
    expect(await list()).toEqual({ shared: [], repos: [{ repoId: 'repo-1', hosts: [] }] });
  });

  it('removing a shared domain leaves a repo\'s own entry, and the answer names that repo', async () => {
    s = testServer();
    await add({ host: 'pypi.org', repoId: 'repo-1' });
    await add({ host: 'pypi.org' });
    expect((await remove({ host: 'pypi.org' })).json()).toEqual({ removed: 'pypi.org', repoId: null, stillAllowedIn: ['repo-1'] });
    expect(repo().profile.network.allowedDomains).toEqual(['pypi.org']);
  });

  it('an unknown repo is repo_not_found', async () => {
    s = testServer();
    expect((await add({ host: 'pypi.org', repoId: 'nope' })).json().code).toBe('repo_not_found');
    expect((await remove({ host: 'pypi.org', repoId: 'nope' })).json().code).toBe('repo_not_found');
  });

  it('effectiveDomains joins the shared domains and the repo\'s own, without duplicates', async () => {
    s = testServer();
    const repos = new RepoStore(s.db);
    repos.create({ id: 'repo-2', name: 'repo-2', profile: { ...profile, network: { allowedDomains: ['api.nuget.org', 'nodejs.org'] } } });
    await add({ host: 'registry.npmjs.org', repoId: 'repo-1' });
    await add({ host: 'nodejs.org' });
    await add({ host: 'github.com' });
    const domains = new AllowedDomains(s.db, repos);
    expect(domains.effectiveDomains('repo-1')).toEqual(['github.com', 'nodejs.org', 'registry.npmjs.org']);
    expect(domains.effectiveDomains('repo-2')).toEqual(['github.com', 'nodejs.org', 'api.nuget.org']);
  });

  it('the claim and the inbox carry the effective list, and the inbox follows a change made after the claim', async () => {
    s = testServer();
    await add({ host: 'registry.npmjs.org', repoId: 'repo-1' });
    await add({ host: 'nodejs.org' });
    const { id } = await createJob(s);
    const claim = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } })).json();
    expect(claim.allowedDomains).toEqual(['nodejs.org', 'registry.npmjs.org']);
    const inbox = async () => (await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/inbox?generation=${claim.generation}`, headers: s.runner })).json();
    expect((await inbox()).allowedDomains).toEqual(['nodejs.org', 'registry.npmjs.org']);

    await add({ host: 'learn.microsoft.com' });
    await remove({ host: 'registry.npmjs.org', repoId: 'repo-1' });
    expect((await inbox()).allowedDomains).toEqual(['learn.microsoft.com', 'nodejs.org']);
  });

  it('every route refuses a request without a token, and a runner\'s token', async () => {
    s = testServer();
    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      const payload = method === 'GET' ? undefined : { host: 'nodejs.org' };
      const none = await s.app.inject({ method, url: URL_, ...(payload ? { payload } : {}) });
      expect(none.statusCode).toBe(401);
      expect(none.json().code).toBe('unauthorized');
      expect((await s.app.inject({ method, url: URL_, headers: s.runner, ...(payload ? { payload } : {}) })).statusCode).toBe(403);
    }
    expect((await list()).shared).toEqual([]);
  });

  it('refuses a body with other fields', async () => {
    s = testServer();
    expect((await add({ host: 'nodejs.org', addedBy: 'mallory' })).json().code).toBe('invalid_request');
  });
});

describe('allowed domain tools', () => {
  async function connect(): Promise<Client> {
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    const client = new Client({ name: 'test-bot', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${s.userToken}` } } }));
    clients.push(client);
    return client;
  }
  async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
    const r = await c.callTool({ name, arguments: args }) as { content: Array<{ text: string }>; isError?: boolean };
    const text = r.content.map(x => x.text).join('');
    return { isError: r.isError === true, text, json: r.isError ? null : JSON.parse(text) };
  }

  it('allowed_domain_add, allowed_domain_list and allowed_domain_remove do what the routes do, as the caller', async () => {
    s = testServer();
    const c = await connect();
    expect((await call(c, 'allowed_domain_add', { host: 'nodejs.org' })).json).toMatchObject({ host: 'nodejs.org', repoId: null });
    expect((await call(c, 'allowed_domain_add', { host: 'pypi.org', repoId: 'repo-1' })).json).toMatchObject({ host: 'pypi.org', repoId: 'repo-1' });
    expect((await call(c, 'allowed_domain_list')).json).toEqual({
      shared: [{ host: 'nodejs.org', addedBy: 'alice', addedAt: expect.any(String) }],
      repos: [{ repoId: 'repo-1', hosts: ['pypi.org'] }],
    });
    expect((await call(c, 'allowed_domain_add', { host: 'nodejs.org' })).text).toMatch(/^domain_exists:/);
    expect((await call(c, 'allowed_domain_add', { host: 'https://nodejs.org' })).text).toMatch(/^domain_invalid: give the host name only: nodejs\.org/);
    expect((await call(c, 'allowed_domain_remove', { host: 'pypi.org' })).text).toMatch(/^domain_not_found:/);
    expect((await call(c, 'allowed_domain_remove', { host: 'pypi.org', repoId: 'repo-1' })).json).toEqual({ removed: 'pypi.org', repoId: 'repo-1', stillAllowedIn: [] });
    expect((await call(c, 'allowed_domain_remove', { host: 'nodejs.org' })).json).toEqual({ removed: 'nodejs.org', repoId: null, stillAllowedIn: [] });
    expect((await list()).shared).toEqual([]);
  });
});
