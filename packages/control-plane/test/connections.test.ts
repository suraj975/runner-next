import { describe, it, expect, afterEach } from 'vitest';
import { testServer, type TestServer } from './helpers.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const TOKEN = 'ATATT-never-in-a-response';
type Method = 'GET' | 'PUT' | 'POST' | 'DELETE';
const user = (method: Method, url: string, payload?: Record<string, unknown>) => s.app.inject({ method, url, headers: s.user, ...(payload ? { payload } : {}) });
const jira = async () => (await user('GET', '/connections/jira')).json();
const site = { baseUrl: 'https://acme.atlassian.net', email: 'me@acme.test' };

function jiraFetch(calls: Array<{ url: string; auth: string | null }>) {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify({ displayName: 'Ada Lovelace' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

describe('the Jira connection', () => {
  it('starts with nothing set and no tracker', async () => {
    s = testServer();
    expect(await jira()).toEqual({ site: null, token: 'missing' });
    expect(await s.jira.current()).toBeNull();
  });

  it('a site and a token saved in Settings make a tracker; the token never comes back', async () => {
    s = testServer();
    expect((await user('PUT', '/connections/jira/site', site)).statusCode).toBe(200);
    const put = await user('PUT', '/connections/jira/token', { value: TOKEN });
    expect(put.statusCode).toBe(200);
    expect(put.body).not.toContain(TOKEN);
    expect(await jira()).toEqual({ site: { ...site, from: 'settings' }, token: 'saved' });
    expect(await s.jira.current()).not.toBeNull();
    expect(s.secretStore.values.get('JIRA_API_TOKEN')).toBe(TOKEN);
    expect(JSON.stringify(s.db.prepare('SELECT * FROM jira_settings').all())).not.toContain(TOKEN);
  });

  it('a token in the environment is used when none is saved, and a saved one wins', async () => {
    s = testServer({ env: { JIRA_API_TOKEN: 'from-env' } });
    await user('PUT', '/connections/jira/site', site);
    expect((await jira()).token).toBe('environment');
    await user('PUT', '/connections/jira/token', { value: TOKEN });
    expect((await jira()).token).toBe('saved');
  });

  it('a site in the config file is shown as such and cannot be changed here', async () => {
    s = testServer({ config: { jira: { ...site, fields: {} } } });
    expect((await jira()).site).toEqual({ ...site, from: 'config' });
    const res = await user('PUT', '/connections/jira/site', { baseUrl: 'https://other.atlassian.net', email: 'x@y.test' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('jira_in_config');
  });

  it('a site must be an https address and an email', async () => {
    s = testServer();
    expect((await user('PUT', '/connections/jira/site', { baseUrl: 'acme', email: 'me@acme.test' })).statusCode).toBe(400);
    expect((await user('PUT', '/connections/jira/site', { baseUrl: 'https://acme.atlassian.net', email: 'me' })).statusCode).toBe(400);
  });

  it('removing the token leaves it missing', async () => {
    s = testServer();
    await user('PUT', '/connections/jira/site', site);
    await user('PUT', '/connections/jira/token', { value: TOKEN });
    expect((await user('DELETE', '/connections/jira/token')).statusCode).toBe(200);
    expect((await jira()).token).toBe('missing');
    expect(s.secretStore.values.has('JIRA_API_TOKEN')).toBe(false);
  });

  it('Test asks Jira who the token belongs to', async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    s = testServer({ fetch: jiraFetch(calls) });
    await user('PUT', '/connections/jira/site', site);
    await user('PUT', '/connections/jira/token', { value: TOKEN });
    const res = await user('POST', '/connections/jira/test');
    expect(res.json()).toEqual({ ok: true, as: 'Ada Lovelace' });
    expect(calls[0]!.url).toBe('https://acme.atlassian.net/rest/api/3/myself');
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from(`me@acme.test:${TOKEN}`).toString('base64')}`);
  });

  it('Test with nothing set says what is missing', async () => {
    s = testServer();
    const res = await user('POST', '/connections/jira/test');
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('jira_not_configured');
  });

  it('a runner token cannot read or change it', async () => {
    s = testServer();
    expect((await s.app.inject({ method: 'GET', url: '/connections/jira', headers: s.runner })).statusCode).toBe(403);
  });
});
