import { describe, it, expect, vi } from 'vitest';
import { JiraTracker, TrackerError, renderTicket, type TicketContext } from '../src/jira/tracker.js';

const BASE = 'https://acme.atlassian.test';
const adf = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

function issue(key: string, type: string, extra: Record<string, unknown> = {}) {
  return {
    key,
    fields: {
      summary: `${key} summary`, description: adf(`${key} description`), issuetype: { name: type }, status: { name: 'To Do' },
      priority: { name: 'High' }, labels: ['api'], attachment: [], subtasks: [], ...extra,
    },
  };
}

function fakeJira(routes: Record<string, unknown | ((url: string) => Response)>) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, headers: init.headers as Record<string, string> });
    const path = url.slice(BASE.length);
    const key = Object.keys(routes).find(k => path.startsWith(k));
    if (!key) return new Response('{"errorMessages":["Issue does not exist"]}', { status: 404 });
    const r = routes[key];
    return typeof r === 'function' ? (r as (u: string) => Response)(url) : new Response(JSON.stringify(r), { status: 200 });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

const FIELDS = { acceptanceCriteria: 'customfield_10001', featureType: 'customfield_10002' };
const tracker = (f: typeof fetch, fields: Record<string, string> = FIELDS) => new JiraTracker({ baseUrl: BASE, email: 'bot@acme.test', token: 'jira-token', fields }, f);

describe('JiraTracker.fetchTicket', () => {
  it('assembles a story with its parent, siblings (without itself), comments, custom fields and attachments', async () => {
    const story = issue('ABC-2', 'Story', {
      parent: { key: 'ABC-1' },
      customfield_10001: adf('Given a user, when they log in, then they see the dashboard'),
      customfield_10002: { value: 'Backend', child: { value: 'API' } },
      attachment: [{ id: '100', filename: 'contract.json', mimeType: 'application/json', size: 120 }],
    });
    const { fetchImpl, calls } = fakeJira({
      '/rest/api/3/issue/ABC-2/comment': { comments: [{ author: { displayName: 'Sam' }, created: '2026-11-01T10:00:00.000+0000', body: adf('Use the v2 endpoint') }] },
      '/rest/api/3/issue/ABC-2?': story,
      '/rest/api/3/issue/ABC-1/comment': { comments: [] },
      '/rest/api/3/issue/ABC-1?': issue('ABC-1', 'Epic', { attachment: [{ id: '200', filename: 'flow.png', mimeType: 'image/png', size: 2048 }] }),
      '/rest/api/3/search/jql?jql=parent%20%3D%20%22ABC-1%22': { issues: [issue('ABC-2', 'Story'), issue('ABC-3', 'Story')] },
      '/rest/api/3/search/jql?jql=parent%20%3D%20%22ABC-2%22': { issues: [] },
    });
    const t = await tracker(fetchImpl).fetchTicket('ABC-2');
    expect(t).toMatchObject({
      key: 'ABC-2', url: `${BASE}/browse/ABC-2`, summary: 'ABC-2 summary', type: 'Story', status: 'To Do', priority: 'High', labels: ['api'],
      description: 'ABC-2 description', acceptanceCriteria: 'Given a user, when they log in, then they see the dashboard', featureType: 'Backend > API',
      comments: [{ author: 'Sam', created: '2026-11-01T10:00:00.000+0000', body: 'Use the v2 endpoint' }],
      parent: { key: 'ABC-1', summary: 'ABC-1 summary', type: 'Epic', description: 'ABC-1 description', comments: [] },
      siblings: [{ key: 'ABC-3', summary: 'ABC-3 summary', status: 'To Do' }],
      children: [],
    });
    expect(t.attachments).toEqual([
      { id: '100', ticket: 'ABC-2', source: 'ticket', filename: 'contract.json', mimeType: 'application/json', size: 120, kind: 'text', name: 'contract.json', skipped: null },
      { id: '200', ticket: 'ABC-1', source: 'parent', filename: 'flow.png', mimeType: 'image/png', size: 2048, kind: 'image', name: 'flow.png', skipped: null },
    ]);
    expect(calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from('bot@acme.test:jira-token').toString('base64')}`);
  });

  // A sub-task or a bug often says "the story's acceptance criteria are the test plan"; only the story's description reached the agent.
  it('reads the parent\'s acceptance criteria, and names the tickets linked to this one', async () => {
    const { fetchImpl, calls } = fakeJira({
      '/rest/api/3/issue/ABC-7/comment': { comments: [] },
      '/rest/api/3/issue/ABC-7?': issue('ABC-7', 'Sub-task', { parent: { key: 'ABC-2' }, issuelinks: [
        { type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: { key: 'ABC-9', fields: { summary: 'Export every column', status: { name: 'In Progress' }, issuetype: { name: 'Story' } } } },
        { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'ABC-8', fields: { summary: 'The API', status: { name: 'Done' }, issuetype: { name: 'Task' } } } },
      ] }),
      '/rest/api/3/issue/ABC-2/comment': { comments: [] },
      '/rest/api/3/issue/ABC-2?': issue('ABC-2', 'Story', { customfield_10001: adf('Given a filter, then only matching rows show') }),
      '/rest/api/3/search/jql?': { issues: [] },
    });
    const t = await tracker(fetchImpl).fetchTicket('ABC-7');
    expect(t.parent).toMatchObject({ key: 'ABC-2', type: 'Story', acceptanceCriteria: 'Given a filter, then only matching rows show' });
    expect(t.links).toEqual([
      { key: 'ABC-9', relation: 'relates to', summary: 'Export every column', type: 'Story', status: 'In Progress' },
      { key: 'ABC-8', relation: 'is blocked by', summary: 'The API', type: 'Task', status: 'Done' },
    ]);
    expect(calls.find(c => c.url.includes('/issue/ABC-7?'))!.url).toContain('issuelinks');
    const md = renderTicket(t);
    expect(md).toMatch(/## Parent ABC-2: ABC-2 summary[\s\S]*### Acceptance criteria\n\nGiven a filter, then only matching rows show/);
    expect(md).toContain('## Linked tickets\n\n- ABC-9 (relates to · Story · In Progress): Export every column\n- ABC-8 (is blocked by · Task · Done): The API');
  });

  it('reads acceptance criteria and feature type only from the custom fields a site configures', async () => {
    const { fetchImpl, calls } = fakeJira({
      '/rest/api/3/issue/ABC-5/comment': { comments: [] },
      '/rest/api/3/issue/ABC-5?': issue('ABC-5', 'Bug', { customfield_10001: adf('not configured, so not read') }),
      '/rest/api/3/search/jql?': { issues: [] },
    });
    const t = await tracker(fetchImpl, {}).fetchTicket('ABC-5');
    expect(t.acceptanceCriteria).toBe('');
    expect(t.featureType).toBeNull();
    expect(calls.some(c => c.url.includes('customfield_10001'))).toBe(false);
  });

  it('reads sub-tasks in full for every type, a bug included: description, acceptance criteria, comments and attachments', async () => {
    const { fetchImpl, calls } = fakeJira({
      '/rest/api/3/issue/BUG-1/comment': { comments: [] },
      '/rest/api/3/issue/BUG-1?': issue('BUG-1', 'Bug', { attachment: [{ id: '1', filename: 'trace.txt', mimeType: 'text/plain', size: 10 }] }),
      '/rest/api/3/issue/BUG-2/comment': { comments: [{ author: { displayName: 'Ana' }, created: '2026-11-02T09:00:00.000+0000', body: adf('Seen on iOS too') }] },
      '/rest/api/3/search/jql?jql=parent%20%3D%20%22BUG-1%22': { issues: [issue('BUG-2', 'Sub-task', {
        customfield_10001: adf('No crash on save'),
        attachment: [{ id: '2', filename: 'notes.md', mimeType: 'application/octet-stream', size: 30 }, { id: '3', filename: 'spec.pdf', mimeType: 'application/pdf', size: 30 }],
      })] },
    });
    const bug = await tracker(fetchImpl).fetchTicket('BUG-1');
    expect(bug).toMatchObject({ siblings: [], parent: null });
    expect(bug.children).toEqual([{
      key: 'BUG-2', summary: 'BUG-2 summary', type: 'Sub-task', status: 'To Do', description: 'BUG-2 description', acceptanceCriteria: 'No crash on save',
      comments: [{ author: 'Ana', created: '2026-11-02T09:00:00.000+0000', body: 'Seen on iOS too' }],
    }]);
    expect(bug.attachments.map(a => [a.id, a.ticket, a.source, a.name, a.skipped])).toEqual([
      ['1', 'BUG-1', 'ticket', 'trace.txt', null],
      ['2', 'BUG-2', 'child', 'notes.md', null],
      ['3', 'BUG-2', 'child', 'spec.pdf', null],
    ]);
    const search = new URL(calls.find(c => c.url.includes('search/jql'))!.url);
    expect(search.searchParams.get('maxResults')).toBe('20');
    expect(search.searchParams.get('fields')).toContain('description');
  });

  it('reads the first 20 sub-tasks in full and names the rest as not read', async () => {
    const keys = Array.from({ length: 23 }, (_, i) => `ABC-${100 + i}`);
    const { fetchImpl, calls } = fakeJira({
      '/rest/api/3/issue/ABC-2/comment': { comments: [] },
      '/rest/api/3/issue/ABC-2?': issue('ABC-2', 'Story'),
      '/rest/api/3/issue/': { comments: [] },
      '/rest/api/3/search/jql?': (url: string) => {
        const u = new URL(url);
        if (u.searchParams.get('fields') === 'summary') {
          const page = u.searchParams.get('nextPageToken') === 't2' ? keys.slice(21) : keys.slice(0, 21);
          return new Response(JSON.stringify({ issues: page.map(k => ({ key: k, fields: { summary: `${k} summary` } })), ...(page.length === 21 ? { nextPageToken: 't2', isLast: false } : { isLast: true }) }));
        }
        return new Response(JSON.stringify({ issues: keys.slice(0, 20).map(k => issue(k, 'Sub-task')), nextPageToken: 'x', isLast: false }));
      },
    });
    const t = await tracker(fetchImpl).fetchTicket('ABC-2');
    expect(t.children).toHaveLength(20);
    expect(t.moreChildren).toEqual(keys.slice(20).map(k => ({ key: k, summary: `${k} summary` })));
    expect(calls.filter(c => c.url.includes('/comment')).length).toBe(21);
    expect(renderTicket(t)).toContain('3 more sub-tasks not read: ABC-120 (ABC-120 summary), ABC-121 (ABC-121 summary), ABC-122 (ABC-122 summary)');
  });

  it('asks for no more sub-tasks when Jira says the first page was the last', async () => {
    const { fetchImpl, calls } = fakeJira({
      '/rest/api/3/issue/ABC-2/comment': { comments: [] },
      '/rest/api/3/issue/ABC-2?': issue('ABC-2', 'Story'),
      '/rest/api/3/search/jql?': { issues: [], isLast: true },
    });
    expect((await tracker(fetchImpl).fetchTicket('ABC-2')).moreChildren).toEqual([]);
    expect(calls.filter(c => c.url.includes('search/jql'))).toHaveLength(1);
    expect(renderTicket(await tracker(fetchImpl).fetchTicket('ABC-2'))).not.toContain('not read');
  });

  it('orders attachments ticket, children, parent and stops at the cap', async () => {
    const files = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, filename: `${prefix}${i}.png`, mimeType: 'image/png', size: 1 }));
    const { fetchImpl } = fakeJira({
      '/rest/api/3/issue/ABC-2/comment': { comments: [] },
      '/rest/api/3/issue/ABC-2?': issue('ABC-2', 'Story', { parent: { key: 'ABC-1' }, attachment: files('t', 10) }),
      '/rest/api/3/issue/ABC-1/comment': { comments: [] },
      '/rest/api/3/issue/ABC-1?': issue('ABC-1', 'Epic', { attachment: files('p', 5) }),
      '/rest/api/3/issue/ABC-3/comment': { comments: [] },
      '/rest/api/3/search/jql?jql=parent%20%3D%20%22ABC-1%22': { issues: [] },
      '/rest/api/3/search/jql?jql=parent%20%3D%20%22ABC-2%22': { issues: [issue('ABC-3', 'Sub-task', { attachment: files('c', 12) })] },
    });
    const t = await tracker(fetchImpl).fetchTicket('ABC-2');
    expect(t.attachments.map(a => a.source)).toEqual([...Array(10).fill('ticket'), ...Array(12).fill('child'), ...Array(5).fill('parent')]);
    expect(t.attachments.filter(a => !a.skipped)).toHaveLength(24);
    expect(t.attachments.slice(24).map(a => [a.source, a.skipped])).toEqual(Array(3).fill(['parent', 'cap_reached']));
  });

  it('pages comments until all are read, oldest first', async () => {
    const comment = (i: number) => ({ author: { displayName: 'Sam' }, created: `2026-11-01T10:${String(i).padStart(2, '0')}:00.000+0000`, body: adf(`c${i}`) });
    const { fetchImpl, calls } = fakeJira({
      '/rest/api/3/issue/ABC-5/comment': (url: string) => {
        const start = Number(new URL(url).searchParams.get('startAt'));
        const page = Array.from({ length: Math.min(100, 130 - start) }, (_, i) => comment((start + i) % 60));
        return new Response(JSON.stringify({ startAt: start, maxResults: 100, total: 130, comments: page }));
      },
      '/rest/api/3/issue/ABC-5?': issue('ABC-5', 'Story'),
      '/rest/api/3/search/jql?': { issues: [] },
    });
    const t = await tracker(fetchImpl).fetchTicket('ABC-5');
    expect(t.comments).toHaveLength(130);
    const pages = calls.filter(c => c.url.includes('/comment'));
    expect(pages).toHaveLength(2);
    expect(new URL(pages[0]!.url).searchParams.get('orderBy')).toBe('created');
  });

  it('names inline images by their downloaded file name', async () => {
    const shot = { type: 'doc', version: 1, content: [{ type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file', id: 'u1', alt: 'shot.png' } }] }] };
    const { fetchImpl } = fakeJira({
      '/rest/api/3/issue/ABC-5/comment': { comments: [{ author: { displayName: 'Sam' }, created: '2026-11-01', body: shot }] },
      '/rest/api/3/issue/ABC-5?': issue('ABC-5', 'Story', { description: shot, attachment: [{ id: '1', filename: 'shot.png', mimeType: 'image/png', size: 1 }] }),
      '/rest/api/3/issue/ABC-6/comment': { comments: [{ author: { displayName: 'Ana' }, created: '2026-11-02', body: shot }] },
      '/rest/api/3/search/jql?': { issues: [issue('ABC-6', 'Sub-task', { attachment: [{ id: '2', filename: 'shot.png', mimeType: 'image/png', size: 1 }] })] },
    });
    const t = await tracker(fetchImpl).fetchTicket('ABC-5');
    expect(t.description).toBe('[image: shot.png]');
    expect(t.comments[0]!.body).toBe('[image: shot.png]');
    expect(t.children[0]!.comments[0]!.body).toBe('[image: ABC-6-shot.png]');
  });

  it('classifies failures by status: not found, unauthorized, unreachable, other', async () => {
    await expect(tracker(fakeJira({}).fetchImpl).fetchTicket('NOPE-1')).rejects.toMatchObject({ code: 'ticket_not_found' });
    const denied = fakeJira({ '/rest/api/3/issue/': () => new Response('Unauthorized', { status: 401 }) });
    await expect(tracker(denied.fetchImpl).fetchTicket('ABC-1')).rejects.toMatchObject({ code: 'tracker_unauthorized' });
    const down = (async () => { throw new Error('getaddrinfo ENOTFOUND'); }) as unknown as typeof fetch;
    await expect(tracker(down).fetchTicket('ABC-1')).rejects.toMatchObject({ code: 'tracker_unreachable' });
    const broken = fakeJira({ '/rest/api/3/issue/': () => new Response('oops', { status: 500 }) });
    const err = await tracker(broken.fetchImpl).fetchTicket('ABC-1').catch(e => e as TrackerError);
    expect(err).toBeInstanceOf(TrackerError);
    expect(err.code).toBe('tracker_error');
    expect(err.message).not.toContain('jira-token');
  });

  it('a missing issue in a project Jira has is a typo, not a task outside Jira', async () => {
    const { fetchImpl } = fakeJira({ '/rest/api/3/project/ABC': { key: 'ABC', name: 'Acme' } });
    const err = await tracker(fetchImpl).fetchTicket('ABC-9999').catch(e => e as TrackerError);
    expect(err).toMatchObject({ code: 'issue_not_found' });
    expect(err.message).toBe('ABC has no issue ABC-9999; check the key');
  });

  it('rejects a key that is not a Jira key before calling Jira', async () => {
    const { fetchImpl, calls } = fakeJira({});
    await expect(tracker(fetchImpl).fetchTicket('../../admin')).rejects.toMatchObject({ code: 'ticket_not_found' });
    expect(calls).toHaveLength(0);
  });
});

describe('JiraTracker.download', () => {
  it('downloads attachment bytes with their media type', async () => {
    const { fetchImpl } = fakeJira({ '/rest/api/3/attachment/content/100': () => new Response('{"a":1}', { status: 200, headers: { 'content-type': 'application/json' } }) });
    const a = await tracker(fetchImpl).download('100');
    expect(a.data.toString()).toBe('{"a":1}');
    expect(a.mimeType).toBe('application/json');
  });
});

describe('renderTicket', () => {
  it('renders the sections the agent needs, in order, and skips empty ones', () => {
    const t: TicketContext = {
      key: 'ABC-2', url: `${BASE}/browse/ABC-2`, summary: 'Add login', type: 'Story', status: 'To Do', priority: 'High', labels: [], featureType: null,
      description: 'Users log in.', acceptanceCriteria: '- shows dashboard', comments: [{ author: 'Sam', created: '2026-11-01', body: 'v2 please' }],
      parent: { key: 'ABC-1', summary: 'Auth epic', type: 'Epic', description: 'All auth work.', comments: [] },
      siblings: [{ key: 'ABC-3', summary: 'Logout', status: 'Done' }],
      children: [{ key: 'ABC-4', summary: 'Login API', type: 'Sub-task', status: 'In Progress', description: 'POST /login.', acceptanceCriteria: 'Returns 401 on a bad password', comments: [{ author: 'Ana', created: '2026-11-03', body: 'Rate limit it' }] }],
      moreChildren: [],
      attachments: [
        { id: '1', ticket: 'ABC-2', source: 'ticket', filename: 'a.png', mimeType: 'image/png', size: 10, kind: 'image', name: 'a.png', skipped: null },
        { id: '2', ticket: 'ABC-4', source: 'child', filename: 'api.md', mimeType: 'application/octet-stream', size: 10, kind: 'text', name: 'api.md', skipped: null },
        { id: '3', ticket: 'ABC-1', source: 'parent', filename: 'spec.pdf', mimeType: 'application/pdf', size: 10, kind: 'document', name: 'spec.pdf', skipped: null },
        { id: '4', ticket: 'ABC-1', source: 'parent', filename: 'old.pdf', mimeType: 'application/pdf', size: 10, kind: null, name: null, skipped: 'pdf' },
      ],
    };
    const md = renderTicket(t);
    const order = ['# ABC-2: Add login', '## Description', '## Acceptance criteria', '## Comments', '## Parent ABC-1: Auth epic',
      '## Sub-task ABC-4: Login API', 'POST /login.', '### Acceptance criteria', '### Comments', '## Sibling tickets', '## Attachments'];
    let at = -1;
    for (const h of order) {
      const i = md.indexOf(h);
      expect(`${h}:${i > at}`).toBe(`${h}:true`);
      at = i;
    }
    expect(md).toContain('Story · To Do · priority High');
    expect(md).toContain('- ABC-3 (Done): Logout');
    expect(md).toContain('**Ana** (2026-11-03):\nRate limit it');
    expect(md).toContain('- a.png (image, from the ticket ABC-2)');
    expect(md).toContain('- api.md (text, from sub-task ABC-4)');
    expect(md).toContain('- spec.pdf (document, from the parent ABC-1)');
    expect(md).toContain('- old.pdf (from the parent ABC-1): not downloaded, a PDF');
    expect(md).not.toContain('Feature type');
  });
});
