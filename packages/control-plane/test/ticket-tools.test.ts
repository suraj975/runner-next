import { afterEach, describe, expect, it } from 'vitest';
import type { JobId } from '@runner-next/core';
import { ticketRef } from '../src/tickets/refs.js';
import { testServer, type TestServer } from './helpers.js';
import { TrackerError, type Tracker } from '../src/jira/tracker.js';

let s: TestServer;
afterEach(async () => { await s?.app.close(); });

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
type Reply = { status?: number; json?: unknown; body?: Buffer; type?: string };
interface Seen { url: string; auth: string | null; body: string }

/** Answers by the start of `METHOD url`, the longest match first; anything else is a failed test. */
function web(replies: Record<string, Reply | ((seen: Seen) => Reply)>) {
  const seen: Seen[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    const one = { url: String(url), auth: headers.get('authorization'), body: String(init.body ?? '') };
    seen.push(one);
    const key = Object.keys(replies).filter(k => `${init.method ?? 'GET'} ${url}`.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    if (!key) throw new Error(`unexpected request ${init.method ?? 'GET'} ${url}`);
    const given = replies[key]!;
    const r = typeof given === 'function' ? given(one) : given;
    return new Response(r.body ? new Uint8Array(r.body) : JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'application/json', ...(r.body ? { 'content-length': String(r.body.length) } : {}) } });
  }) as unknown as typeof fetch;
  return { f, seen };
}

const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
  const r = await s.app.inject({ method, url, headers: s.user, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, json: r.json() };
};
const lookup = (ticket: string, tool?: string) => call('POST', '/tickets/lookup', { ticket, ...(tool ? { tool } : {}) });
const create = (body: object) => call('POST', '/jobs', { repoId: 'repo-1', templateId: 'standard', ...body });
const artifact = (id: string, kind: string) => { const a = s.store.latestArtifact(id as JobId, kind); return a ? s.store.getArtifact(a.artifactId)!.content : null; };
const download = (job: string, id: string) => s.app.inject({ method: 'GET', url: `/runner/jobs/${job}/attachments/${encodeURIComponent(id)}`, headers: s.runner });

const GH = 'https://api.github.com/repos/acme/shop/issues';
const IMAGE = 'https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555';
const github = {
  'GET https://api.github.com/user': { json: { login: 'sam' } },
  [`GET ${GH}/12`]: { json: {
    number: 12, title: 'Refund button does nothing', state: 'open', state_reason: null, html_url: 'https://github.com/acme/shop/issues/12', comments: 1, labels: [{ name: 'bug' }], type: { name: 'Bug' },
    body: `Press Refund.\r\n\r\n![screen](${IMAGE})\r\n\r\n![badge](https://badges.example.com/a.png)`,
  } },
  [`GET ${GH}/12/comments`]: { json: [{ body: 'Also on phones', created_at: '2026-01-02T00:00:00Z', user: { login: 'kim' } }] },
  [`GET ${GH}/12/sub_issues`]: { json: [{ number: 13, title: 'Server side', state: 'closed', state_reason: 'completed', html_url: 'x', comments: 0, labels: [], body: 'The API' }] },
  [`GET ${GH}/12/parent`]: { status: 404 },
  [`GET ${IMAGE}`]: { body: PNG, type: 'image/png' },
};

const NOTION_ID = '1a2b3c4d5e6f708192a3b4c5d6e7f809';
const NOTION = '1a2b3c4d-5e6f-7081-92a3-b4c5d6e7f809';
const notion = {
  'GET https://api.notion.com/v1/users/me': { json: { name: 'Runner' } },
  [`GET https://api.notion.com/v1/pages/${NOTION}`]: { json: { id: NOTION, url: `https://www.notion.so/Dark-mode-${NOTION_ID}`, properties: {
    Task: { type: 'title', title: [{ plain_text: 'Dark ' }, { plain_text: 'mode' }] }, Status: { type: 'status', status: { name: 'In progress' } }, Owner: { type: 'people', people: [{ name: 'Kim' }] },
  } } },
  [`GET https://api.notion.com/v1/pages/${NOTION}/markdown`]: (seen: Seen) => ({ json: { markdown: `Add a switch.\n\n![Mock](https://prod-files-secure.s3.us-west-2.amazonaws.com/a/b/mock.png?sig=${seen.url.length}${Math.random()})`, truncated: false, unknown_block_ids: [] } }),
  'GET https://api.notion.com/v1/comments': { status: 403, json: { code: 'restricted_resource' } },
  'GET https://prod-files-secure.s3.us-west-2.amazonaws.com/a/b/mock.png': { body: PNG, type: 'image/png' },
};

const ASANA = 'https://app.asana.com/api/1.0';
const asana = {
  [`GET ${ASANA}/users/me`]: { json: { data: { name: 'Sam' } } },
  [`GET ${ASANA}/tasks/222?`]: { json: { data: { gid: '222', name: 'Export to CSV', notes: 'All columns.', completed: false, permalink_url: 'https://app.asana.com/0/111/222', tags: [{ name: 'web' }],
    memberships: [{ project: { name: 'Shop' }, section: { name: 'In progress' } }], custom_fields: [{ name: 'Priority', display_value: 'High' }, { name: 'Size', display_value: null }], parent: null } } },
  [`GET ${ASANA}/tasks/222/stories`]: (seen: Seen) => seen.url.includes('offset=next')
    ? { json: { data: [{ resource_subtype: 'comment_added', text: 'Use commas', created_at: '2026-01-03T00:00:00Z', created_by: { name: 'Kim' } }], next_page: null } }
    : { json: { data: [{ resource_subtype: 'assigned', text: 'Sam assigned it' }], next_page: { offset: 'next' } } },
  [`GET ${ASANA}/tasks/222/subtasks`]: { json: { data: [{ gid: '333', name: 'Headers', notes: 'First row', completed: true }] } },
  [`GET ${ASANA}/tasks/333/stories`]: { json: { data: [] } },
  [`GET ${ASANA}/attachments?parent=222`]: { json: { data: [
    { gid: '901', name: 'sample.png', size: 8, download_url: 'https://asana-files.example.com/old', resource_subtype: 'asana' },
    { gid: '902', name: 'Mock', size: null, download_url: null, view_url: 'https://www.figma.com/file/1', resource_subtype: 'external' },
  ] } },
  [`GET ${ASANA}/attachments?parent=333`]: { json: { data: [] } },
  [`GET ${ASANA}/attachments/901`]: { json: { data: { gid: '901', name: 'sample.png', download_url: 'https://asana-files.example.com/new' } } },
  'GET https://asana-files.example.com/new': { body: PNG, type: 'image/png' },
};

const linearIssue = {
  identifier: 'ENG-7', url: 'https://linear.app/acme/issue/ENG-7/faster-search', title: 'Faster search', description: 'Under 1s.\n\n![shot](https://uploads.linear.app/a/b/c)', priorityLabel: 'High', state: { name: 'Todo' },
  labels: { nodes: [{ name: 'web' }] }, comments: { nodes: [{ body: 'second', createdAt: '2026-01-03', user: { name: 'Kim' } }, { body: 'first', createdAt: '2026-01-02', user: null }] },
  parent: { identifier: 'ENG-1', title: 'Search', description: 'Epic', comments: { nodes: [] } },
  children: { nodes: [{ identifier: 'ENG-8', title: 'Index', description: 'Add one', state: { name: 'Done' }, comments: { nodes: [] } }] },
  attachments: { nodes: [{ title: 'Design', url: 'https://www.figma.com/file/2' }] }, relations: { nodes: [{ type: 'blocks', relatedIssue: { identifier: 'ENG-9', title: 'Release', state: { name: 'Todo' } } }] },
};
const linear = {
  'POST https://api.linear.app/graphql': (seen: Seen): Reply => {
    if (seen.auth !== 'lin_good') return { status: 401, json: { errors: [{ message: 'Authentication required', extensions: { code: 'AUTHENTICATION_ERROR' } }] } };
    const id = (JSON.parse(seen.body) as { variables: { id?: string } }).variables.id;
    if (!id) return { json: { data: { viewer: { name: 'Sam' } } } };
    return id === 'ENG-7' ? { json: { data: { issue: linearIssue } } } : { json: { data: null, errors: [{ message: 'Entity not found: Issue', extensions: { code: 'INPUT_ERROR' } }] } };
  },
  'GET https://uploads.linear.app/a/b/c': { body: PNG, type: 'image/png' },
};

const jira = (keys: string[]): Tracker => ({
  fetchTicket: async key => {
    if (!keys.includes(key)) throw new TrackerError('ticket_not_found', `Jira has no ${key}`);
    return { key, url: `https://acme.test/browse/${key}`, summary: `Jira ${key}`, type: 'Story', status: 'To Do', priority: '', labels: [], featureType: null, description: 'From Jira', acceptanceCriteria: '', comments: [], parent: null, siblings: [], children: [], moreChildren: [], attachments: [] };
  },
  download: async () => ({ data: PNG, mimeType: 'image/png' }),
});

const connect = (tool: string, value: string) => call('PUT', `/connections/tickets/${tool}/token`, { value });

describe('a ticket link or key', () => {
  it('says its tool and what the tool calls it', () => {
    const cases: Array<[string, string, string]> = [
      ['https://app.asana.com/0/111/222', 'asana', '222'], ['https://app.asana.com/0/111/222/f', 'asana', '222'], ['https://app.asana.com/1/9/project/111/task/222?focus=true', 'asana', '222'],
      [`https://www.notion.so/acme/Dark-mode-${NOTION_ID}`, 'notion', NOTION], [`https://www.notion.so/acme/ffffffffffffffffffffffffffffffff?v=1&p=${NOTION_ID}`, 'notion', NOTION], [`https://app.notion.com/p/${NOTION}`, 'notion', NOTION],
      ['https://linear.app/acme/issue/eng-7/faster-search', 'linear', 'ENG-7'], ['https://github.com/acme/shop/issues/12#issuecomment-1', 'github', 'acme/shop#12'],
      ['https://github.com/orgs/acme/projects/1/views/1?pane=issue&itemId=5&issue=acme%7Cshop%7C12', 'github', 'acme/shop#12'], ['acme/shop#12', 'github', 'acme/shop#12'],
      ['https://acme.atlassian.net/browse/demo-4', 'jira', 'DEMO-4'], ['https://acme.atlassian.net/jira/software/projects/DEMO/boards/1?selectedIssue=DEMO-4', 'jira', 'DEMO-4'],
    ];
    for (const [given, tool, id] of cases) expect(ticketRef(given), given).toMatchObject({ tool, id });
    expect(ticketRef(' demo-4 ')).toEqual({ tool: null, key: 'DEMO-4' });
  });

  it('refuses what is not one ticket, with a name', () => {
    for (const bad of ['https://trello.com/c/abc', 'https://github.com/acme/shop/pull/3', 'https://app.asana.com/0/111/list', 'https://linear.app.evil.test/acme/issue/ENG-7', 'fix the header', 'https://github.com/acme/..%2f..%2fuser/issues/1']) {
      expect(() => ticketRef(bad), bad).toThrowError(expect.objectContaining({ code: 'unknown_ticket_link' }));
    }
  });
});

describe('connecting a ticket tool', () => {
  it('keeps a token the tool accepts in the secret store, says whose it is, and never shows it', async () => {
    const { f, seen } = web(asana);
    s = testServer({ fetch: f });
    expect((await call('GET', '/connections/tickets')).json.tools).toEqual(['jira', 'asana', 'notion', 'linear', 'github'].map(id => ({ id, connected: false })));
    const r = await connect('asana', 'secret-asana');
    expect(r.json.as).toBe('Sam');
    expect(r.json.tools).toContainEqual({ id: 'asana', connected: true });
    expect(JSON.stringify(r.json)).not.toContain('secret-asana');
    expect(seen.every(x => x.url.startsWith(ASANA))).toBe(true);
    expect((await call('DELETE', '/connections/tickets/asana/token')).json.tools).toContainEqual({ id: 'asana', connected: false });
    expect(await s.secretStore.names()).toEqual([]);
  });

  it('does not keep one the tool refuses', async () => {
    s = testServer({ fetch: web(linear).f });
    expect(await connect('linear', 'lin_bad')).toMatchObject({ status: 409, json: { code: 'tracker_unauthorized' } });
    expect(await s.secretStore.names()).toEqual([]);
    expect((await connect('jira', 'x')).status).toBe(400);
  });

  it('needs a signed-in person', async () => {
    s = testServer();
    expect((await s.app.inject({ method: 'GET', url: '/connections/tickets' })).statusCode).toBe(401);
    expect((await s.app.inject({ method: 'POST', url: '/tickets/lookup', payload: { ticket: 'DEMO-1' } })).statusCode).toBe(401);
    expect((await s.app.inject({ method: 'POST', url: '/tickets/lookup', headers: s.runner, payload: { ticket: 'DEMO-1' } })).statusCode).toBe(403);
  });
});

describe('a job from GitHub Issues', () => {
  it('shows what was found, then reads the issue with its comments, sub-issues and the pictures GitHub keeps', async () => {
    const { f, seen } = web(github);
    s = testServer({ fetch: f });
    await connect('github', 'gh-secret');
    expect((await lookup('https://github.com/acme/shop/issues/12')).json).toMatchObject({ state: 'found', tool: 'github', key: 'GH-12', title: 'Refund button does nothing', status: 'Open', subtasks: 1, comments: 1, images: 1, files: 0 });
    const made = await create({ ticket: 'https://github.com/acme/shop/issues/12', ticketText: 'Backend only' });
    expect(made.status).toBe(201);
    expect(made.json.job.ticketKey).toBe('GH-12');
    const id = made.json.job.id as string;
    const text = artifact(id, 'ticket')!;
    expect(text).toContain('# GH-12: Refund button does nothing');
    expect(text).toContain('Also on phones');
    expect(text).toContain('GH-13');
    expect(text).toContain('https://badges.example.com/a.png');
    expect(text).toContain('Backend only');
    const ctx = JSON.parse(artifact(id, 'ticket_context')!);
    expect(ctx).toMatchObject({ tool: 'github', children: [{ key: 'GH-13', status: 'Closed' }] });
    expect(ctx.attachments).toHaveLength(1);
    expect(ctx.attachments[0]).toMatchObject({ mimeType: 'image/png', skipped: null });
    expect(text).toContain(`[image: ${ctx.attachments[0].filename}]`);
    const got = await download(id, ctx.attachments[0].id);
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.equals(PNG)).toBe(true);
    // The token goes to GitHub only, and a picture kept elsewhere is not asked for.
    expect(seen.filter(x => x.auth).every(x => ['api.github.com', 'github.com'].includes(new URL(x.url).hostname))).toBe(true);
    expect(seen.some(x => x.url.includes('badges.example.com'))).toBe(false);
    expect((await call('GET', `/jobs/${id}`)).json.links).toMatchObject({ projects: [], tickets: { 'GH-12': 'https://github.com/acme/shop/issues/12' } });
    expect((await download(id, `github:acme/shop#12:0000000000000000`)).json().code).toBe('attachment_not_found');
  });

  it('a pull request is not a ticket, and one the token cannot see says what to check', async () => {
    s = testServer({ fetch: web({ ...github, [`GET ${GH}/12`]: { json: { number: 12, title: 'x', pull_request: {} } }, [`GET ${GH}/99`]: { status: 404 } }).f });
    await connect('github', 'gh-secret');
    expect(await lookup('acme/shop#12')).toMatchObject({ status: 409, json: { code: 'ticket_not_found', message: expect.stringContaining('pull request') } });
    expect(await lookup('acme/shop#99')).toMatchObject({ status: 409, json: { code: 'ticket_not_found', message: expect.stringContaining('token can read issues') } });
  });
});

describe('a job from Notion', () => {
  it('takes the next free name, and finds a picture again when its signed address has changed', async () => {
    const { f, seen } = web(notion);
    s = testServer({ fetch: f });
    await connect('notion', 'ntn');
    const link = `https://www.notion.so/acme/Dark-mode-${NOTION_ID}`;
    expect((await lookup(link)).json).toMatchObject({ state: 'found', tool: 'notion', key: null, nextName: 'TASK-1', title: 'Dark mode', status: 'In progress', comments: 0, images: 1 });
    const made = await create({ ticket: link });
    expect(made.json.job.ticketKey).toBe('TASK-1');
    const ctx = JSON.parse(artifact(made.json.job.id, 'ticket_context')!);
    expect(ctx.description).toContain('Owner: Kim');
    expect(ctx.description).toContain('[image: mock.png]');
    expect((await download(made.json.job.id, ctx.attachments[0].id)).rawPayload.equals(PNG)).toBe(true);
    expect(seen.filter(x => x.url.includes('amazonaws')).every(x => x.auth === null)).toBe(true);
    expect((await create({ ticket: link, name: 'dark-mode' })).json.job.ticketKey).toBe('dark-mode');
  });

  it('a page that is not shared says how to share it', async () => {
    s = testServer({ fetch: web({ ...notion, [`GET https://api.notion.com/v1/pages/${NOTION}`]: { status: 404, json: { code: 'object_not_found' } }, [`GET https://api.notion.com/v1/pages/${NOTION}/markdown`]: { status: 404 } }).f });
    await connect('notion', 'ntn');
    expect(await lookup(`https://www.notion.so/x-${NOTION_ID}`)).toMatchObject({ status: 409, json: { code: 'ticket_not_found', message: expect.stringContaining('Connections') } });
  });
});

describe('a job from Asana', () => {
  it('reads the notes, fields, every page of comments, subtasks and files', async () => {
    s = testServer({ fetch: web(asana).f });
    await connect('asana', 'a');
    expect((await lookup('https://app.asana.com/0/111/222')).json).toMatchObject({ state: 'found', key: null, title: 'Export to CSV', status: 'In progress', subtasks: 1, comments: 1, images: 1 });
    const id = (await create({ ticket: 'https://app.asana.com/0/111/222' })).json.job.id as string;
    const text = artifact(id, 'ticket')!;
    for (const t of ['# TASK-1: Export to CSV', 'All columns.', 'Priority: High', 'Use commas', 'First row', 'https://www.figma.com/file/1']) expect(text).toContain(t);
    expect(text).not.toContain('Sam assigned it');
    const [file] = JSON.parse(artifact(id, 'ticket_context')!).attachments;
    expect(file).toMatchObject({ filename: 'sample.png', kind: 'image' });
    expect((await download(id, file.id)).rawPayload.equals(PNG)).toBe(true);
  });
});

describe('a job from Linear', () => {
  it('reads the issue by its key when Linear is the connected tool, and sends the key only to Linear', async () => {
    const { f, seen } = web(linear);
    s = testServer({ fetch: f });
    await connect('linear', 'lin_good');
    const made = await create({ ticketKey: 'eng-7' });
    expect(made.json.job.ticketKey).toBe('ENG-7');
    const ctx = JSON.parse(artifact(made.json.job.id, 'ticket_context')!);
    expect(ctx).toMatchObject({ tool: 'linear', priority: 'High', parent: { key: 'ENG-1' }, children: [{ key: 'ENG-8', status: 'Done' }], links: [{ key: 'ENG-9', relation: 'blocks' }] });
    expect(ctx.comments.map((c: { body: string }) => c.body)).toEqual(['first', 'second']);
    expect(ctx.description).toContain('https://www.figma.com/file/2');
    expect((await download(made.json.job.id, ctx.attachments[0].id)).rawPayload.equals(PNG)).toBe(true);
    expect(seen.every(x => new URL(x.url).hostname.endsWith('linear.app'))).toBe(true);
  });

  it('a key Linear does not have, with a description, is a written task; without one it is refused', async () => {
    s = testServer({ fetch: web(linear).f });
    await connect('linear', 'lin_good');
    expect((await create({ ticketKey: 'ENG-70' })).json.code).toBe('ticket_not_found');
    const made = await create({ ticketKey: 'ENG-70', ticketText: 'Rename the button' });
    expect(made.status).toBe(201);
    expect(artifact(made.json.job.id, 'ticket')).toContain('Rename the button');
  });

  it('asks which tool a key is in when Jira is connected too; ticketKey keeps meaning Jira', async () => {
    s = testServer({ fetch: web(linear).f, tracker: jira(['ENG-7']) });
    await connect('linear', 'lin_good');
    expect((await lookup('ENG-7')).json).toEqual({ state: 'choose', tools: ['jira', 'linear'] });
    expect((await lookup('ENG-7', 'linear')).json).toMatchObject({ state: 'found', title: 'Faster search' });
    expect((await create({ ticket: 'ENG-7' })).json.code).toBe('ticket_tool_ambiguous');
    expect(artifact((await create({ ticket: 'ENG-7', tool: 'linear' })).json.job.id, 'ticket')).toContain('Faster search');
    expect(artifact((await create({ ticketKey: 'ENG-7' })).json.job.id, 'ticket')).toContain('From Jira');
  });
});

describe('a job with no ticket', () => {
  it('is the written task under its name, never looked up, and takes the next free TASK number', async () => {
    s = testServer({ tracker: jira(['DEMO-4', 'TASK-1']) });
    const first = await create({ ticketText: 'Rename the export button' });
    expect(first.json.job.ticketKey).toBe('TASK-1');
    expect(artifact(first.json.job.id, 'ticket')).toBe('Rename the export button');
    expect((await create({ ticketText: 'x', name: 'DEMO-4' })).json.job.ticketKey).toBe('DEMO-4');
    await create({ ticketText: 'x', name: 'TASK-9' });
    expect((await create({ ticketText: 'x' })).json.job.ticketKey).toBe('TASK-10');
    expect((await call('GET', '/connections/tickets')).json.nextName).toBe('TASK-11');
  });

  it('is refused when there is nothing to do', async () => {
    s = testServer();
    expect(await create({})).toMatchObject({ status: 409, json: { code: 'task_missing' } });
    expect(await create({ name: 'TASK-3', ticketText: '  ' })).toMatchObject({ status: 409, json: { code: 'task_missing' } });
    expect(s.store.listJobs({})).toEqual([]);
  });
});

describe('a link to a tool that is not connected', () => {
  it('is named by the lookup, and refused by the job', async () => {
    s = testServer({ tracker: jira([]) });
    const link = `https://www.notion.so/x-${NOTION_ID}`;
    expect((await lookup(link)).json).toEqual({ state: 'connect', tool: 'notion' });
    expect(await create({ ticket: link })).toMatchObject({ status: 409, json: { code: 'ticket_tool_not_connected' } });
    expect(await create({ ticketKey: link })).toMatchObject({ status: 409, json: { code: 'ticket_tool_not_connected' } });
    await s.app.close();
    s = testServer();
    expect(await lookup('DEMO-1')).toMatchObject({ status: 409, json: { code: 'ticket_tool_not_connected' } });
  });
});

describe('more tickets in one job', () => {
  it('come from any connected tool by link, each without a number under its own name, and one ticket only once', async () => {
    s = testServer({ fetch: web({ ...github, ...asana }).f, tracker: jira(['DEMO-4']) });
    await connect('github', 'g');
    await connect('asana', 'a');
    const made = await create({ ticket: 'https://app.asana.com/0/111/222', alsoCovers: ['DEMO-4', 'https://github.com/acme/shop/issues/12'] });
    expect(made.json.job).toMatchObject({ ticketKey: 'TASK-1', alsoCovers: ['DEMO-4', 'GH-12'] });
    expect(artifact(made.json.job.id, 'ticket')).toContain('# Also covers GH-12');
    const twice = await create({ ticket: 'https://app.asana.com/0/111/222', alsoCovers: ['https://app.asana.com/0/111/222/f'] });
    expect(twice).toMatchObject({ status: 409, json: { code: 'ticket_already_in_job' } });
  });
});
