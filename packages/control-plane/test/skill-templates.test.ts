import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SHIPPED_TEMPLATES } from '@runner-next/core';
import { testServer, createJob, type TestServer } from './helpers.js';

let s: TestServer;
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await s?.app.close();
});

type View = { name: string; title: string; skills: string[]; source: string; updatedBy?: string };
const list = async (): Promise<View[]> => (await s.app.inject({ method: 'GET', url: '/skill-templates', headers: s.user })).json().templates;
const put = (name: string, payload: unknown, headers = s.user) => s.app.inject({ method: 'PUT', url: `/skill-templates/${name}`, headers, payload: payload as Record<string, unknown> });

describe('skill templates', () => {
  it('lists the shipped templates; a library save adds one or replaces a shipped one, and deleting brings the shipped one back', async () => {
    s = testServer();
    expect((await list()).map(t => `${t.name}:${t.source}`)).toEqual(['standard:shipped', 'starter:shipped']);
    expect((await list())[1]!.skills).toEqual(SHIPPED_TEMPLATES[1]!.skills);

    const team = await put('team', { title: 'Team', description: 'ours', skills: ['tdd-vertical-slices'] });
    expect(team.statusCode).toBe(200);
    expect(team.json().template).toMatchObject({ name: 'team', source: 'library', updatedBy: 'alice' });

    expect((await put('starter', { title: 'Lean starter', description: '', skills: ['plan-from-ticket'] })).statusCode).toBe(200);
    const after = await list();
    expect(after.map(t => `${t.name}:${t.source}`)).toEqual(['standard:shipped', 'starter:library', 'team:library']);
    expect(after.find(t => t.name === 'starter')).toMatchObject({ title: 'Lean starter', skills: ['plan-from-ticket'], updatedBy: 'alice', updatedAt: expect.any(String) });

    expect((await s.app.inject({ method: 'DELETE', url: '/skill-templates/starter', headers: s.user })).statusCode).toBe(200);
    expect((await list()).find(t => t.name === 'starter')).toMatchObject({ source: 'shipped', title: 'Starter' });
    expect((await s.app.inject({ method: 'DELETE', url: '/skill-templates/standard', headers: s.user })).json().code).toBe('skill_template_shipped');
    expect((await s.app.inject({ method: 'DELETE', url: '/skill-templates/nope', headers: s.user })).json().code).toBe('skill_template_not_found');
  });

  it('refuses an invalid template with invalid_skill_template, and needs a user token', async () => {
    s = testServer();
    const bad = await put('Bad Name', { title: 'x', description: '', skills: [] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('invalid_skill_template');
    expect((await put('ok', { title: '', description: '', skills: [] })).json().code).toBe('invalid_skill_template');
    expect((await put('ok', { title: 't', description: '', skills: ['Not A Skill'] })).json().code).toBe('invalid_skill_template');
    expect((await put('ok', { title: 't', description: '', skills: [], extra: 1 })).json().code).toBe('invalid_skill_template');
    expect((await put('ok', { title: 't', description: '', skills: [] }, s.runner)).statusCode).toBe(403);
    expect((await s.app.inject({ method: 'GET', url: '/skill-templates' })).statusCode).toBe(401);
  });

  it('the runner inbox carries the job\'s template: the job\'s own, else the repo\'s, null when unknown', async () => {
    s = testServer();
    await put('team', { title: 'Team', description: '', skills: ['tdd-vertical-slices'] });
    const inboxFor = async (config?: Record<string, unknown>) => {
      const { id } = await createJob(s, config ? { config } : {});
      const claim = (await s.app.inject({ method: 'POST', url: '/runner/claim', headers: s.runner, payload: { repoIds: ['repo-1'] } })).json();
      const inbox = (await s.app.inject({ method: 'GET', url: `/runner/jobs/${id}/inbox?generation=${claim.generation}`, headers: s.runner })).json();
      await s.app.inject({ method: 'POST', url: `/jobs/${id}/commands`, headers: s.user, payload: { type: 'cancel' } });
      await s.app.inject({ method: 'POST', url: `/runner/jobs/${id}/lease/release`, headers: s.runner, payload: { generation: claim.generation, reason: 'released' } });
      return inbox.skillTemplate;
    };
    expect(await inboxFor()).toEqual({ name: 'standard', skills: SHIPPED_TEMPLATES[0]!.skills });
    expect(await inboxFor({ skillTemplate: 'team' })).toEqual({ name: 'team', skills: ['tdd-vertical-slices'] });
    expect(await inboxFor({ skillTemplate: 'ghost' })).toBeNull();
  });
});

describe('skill template MCP tools', () => {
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

  it('skill_save stores a library skill, skill_template_save groups skills, skill_templates_list shows both', async () => {
    s = testServer();
    const c = await connect();
    const saved = await call(c, 'skill_save', { name: 'api-contracts', markdown: '---\nname: api-contracts\ndescription: Check DTOs.\nphases: [review]\ndefault: true\n---\nCheck DTOs.\n' });
    expect(saved.json.skill).toMatchObject({ name: 'api-contracts', source: 'library' });
    expect((await s.app.inject({ method: 'GET', url: '/skills', headers: s.user })).json().library).toEqual(['api-contracts']);
    const noPhases = await call(c, 'skill_save', { name: 'x', markdown: '---\nname: x\ndescription: d\n---\nbody' });
    expect(noPhases).toMatchObject({ isError: true, text: expect.stringMatching(/^invalid_skill:/) });

    const t = await call(c, 'skill_template_save', { name: 'team', title: 'Team', description: 'ours', skills: ['api-contracts'] });
    expect(t.json.template).toMatchObject({ name: 'team', source: 'library' });
    expect((await call(c, 'skill_template_save', { name: 'Bad', title: 't', description: '', skills: [] })).text).toMatch(/^invalid_skill_template:/);
    expect((await call(c, 'skill_templates_list')).json.templates.map((x: View) => x.name)).toEqual(['standard', 'starter', 'team']);
  });

  it('skill_save refuses a skill written for a chat session and says how to fix it; keepAsWritten saves it anyway', async () => {
    s = testServer();
    const c = await connect();
    const tools = (await c.listTools()).tools;
    expect(tools.find(t => t.name === 'skill_save')!.description).toContain('submit_plan');
    expect(JSON.parse((await call(c, 'skill_guide')).text).guide).toContain('decisions');
    const chatty = '---\nname: chatty\ndescription: d\nphases: [analysis]\ndefault: true\n---\nAsk questions one at a time. Save the spec to docs/specs/x.md, then git commit it.\n';
    const refused = await call(c, 'skill_save', { name: 'chatty', markdown: chatty });
    expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(/^skill_conflicts:/) });
    for (const code of ['commits', 'waits_for_person', 'writes_files']) expect(refused.text).toContain(code);
    expect(refused.text).toContain('decisions');
    expect((await s.app.inject({ method: 'GET', url: '/skills', headers: s.user })).json().library).toEqual([]);
    const kept = await call(c, 'skill_save', { name: 'chatty', markdown: chatty, keepAsWritten: true });
    expect(kept.json.skill).toMatchObject({ name: 'chatty' });
    expect(kept.json.conflicts.map((x: { code: string }) => x.code)).toEqual(['commits', 'waits_for_person', 'writes_files']);
  });

  it('the HTTP save refuses a clashing skill by name, as MCP does, unless it is kept as written', async () => {
    s = testServer();
    const markdown = '---\nname: chatty\ndescription: d\nphases: [analysis]\ndefault: true\n---\nWait for the developer to approve.\n';
    const refused = await s.app.inject({ method: 'PUT', url: '/skills/chatty', headers: s.user, payload: { markdown } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('skill_conflicts');
    expect((await s.app.inject({ method: 'GET', url: '/skills/chatty', headers: s.user })).statusCode).toBe(404);
    const kept = await s.app.inject({ method: 'PUT', url: '/skills/chatty', headers: s.user, payload: { markdown, keepAsWritten: true } });
    expect(kept.json()).toMatchObject({ skill: { name: 'chatty' }, conflicts: [{ code: 'waits_for_person' }] });
  });
});
