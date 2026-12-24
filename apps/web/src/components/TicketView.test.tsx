// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, within, cleanup } from '@testing-library/react';
import { TicketView } from './TicketView';

afterEach(cleanup);

const context = JSON.stringify({
  key: 'ABC-2', url: 'https://acme.atlassian.test/browse/ABC-2', summary: 'Add login', type: 'Story', status: 'To Do', priority: 'High', labels: [], featureType: null,
  description: 'Users log in.', acceptanceCriteria: 'Shows the dashboard', comments: [{ author: 'Sam', created: '2026-11-01T10:00:00.000+0000', body: 'v2 please' }],
  parent: { key: 'ABC-1', summary: 'Auth epic', type: 'Epic', description: 'All auth work.', comments: [] },
  siblings: [],
  children: [{ key: 'ABC-4', summary: 'Login API', type: 'Sub-task', status: 'In Progress', description: 'POST /login.', acceptanceCriteria: '401 on a bad password',
    comments: [{ author: 'Ana', created: '2026-11-03T09:00:00.000+0000', body: 'Rate limit it' }] }],
  attachments: [
    { id: '1', ticket: 'ABC-2', source: 'ticket', filename: 'a.png', mimeType: 'image/png', size: 10, kind: 'image', name: 'a.png', skipped: null },
    { id: '2', ticket: 'ABC-4', source: 'child', filename: 'huge.png', mimeType: 'image/png', size: 9e9, kind: 'image', name: null, skipped: 'too_big' },
    { id: '3', ticket: 'ABC-1', source: 'parent', filename: 'spec.pdf', mimeType: 'application/pdf', size: 10, kind: null, name: null, skipped: 'pdf' },
    { id: '4', ticket: 'ABC-1', source: 'parent', filename: 'late.png', mimeType: 'image/png', size: 10, kind: 'image', name: null, skipped: 'cap_reached' },
  ],
});

describe('TicketView', () => {
  it('shows the ticket, its sub-tasks with their comments, and which attachments were downloaded or skipped and why', () => {
    render(<TicketView context={context} text={null} downloads={{ downloaded: ['1'], failed: [] }} />);
    expect(screen.getByRole('heading', { name: /ABC-2: Add login/ })).toBeTruthy();
    expect(screen.getByText('Users log in.')).toBeTruthy();
    expect(screen.getByText('v2 please')).toBeTruthy();

    const sub = screen.getByRole('region', { name: 'Sub-task ABC-4' });
    expect(within(sub).getByText(/Login API/)).toBeTruthy();
    expect(within(sub).getByText('POST /login.')).toBeTruthy();
    expect(within(sub).getByText('401 on a bad password')).toBeTruthy();
    expect(within(sub).getByText('Rate limit it')).toBeTruthy();
    expect(within(sub).getByText(/Ana/)).toBeTruthy();

    const files = within(screen.getByRole('region', { name: 'Attachments' })).getAllByRole('listitem').map(li => li.textContent);
    expect(files).toEqual([
      expect.stringMatching(/a\.png.*the ticket ABC-2.*Downloaded/),
      expect.stringMatching(/huge\.png.*sub-task ABC-4.*Skipped: too big/),
      expect.stringMatching(/spec\.pdf.*the parent ABC-1.*Skipped: a PDF/),
      expect.stringMatching(/late\.png.*the parent ABC-1.*Skipped: the 24-file cap was reached/),
    ]);
  });

  it('a ticket from another tool opens there, without the parts that tool does not have (plan 72)', () => {
    const { priority: _, ...c } = JSON.parse(context);
    render(<TicketView text={null} context={JSON.stringify({ ...c, tool: 'notion', type: '', priority: '', url: 'https://www.notion.so/x' })} />);
    const open = screen.getByRole('link', { name: 'open in Notion' });
    expect(open.getAttribute('href')).toBe('https://www.notion.so/x');
    expect(open.parentElement!.textContent).toBe('To Do · open in Notion');
  });

  it('shows the parent\'s acceptance criteria and the linked tickets; a job from before they were read shows neither', () => {
    const c = JSON.parse(context);
    render(<TicketView text={null} downloads={{ downloaded: [], failed: [] }} context={JSON.stringify({ ...c,
      parent: { ...c.parent, acceptanceCriteria: 'Only matching rows show' },
      links: [{ key: 'ABC-9', relation: 'relates to', summary: 'Export every column', type: 'Story', status: 'In Progress' }] })} />);
    const parent = screen.getByRole('region', { name: 'Parent ABC-1' });
    expect(within(parent).getByText('Acceptance criteria')).toBeTruthy();
    expect(within(parent).getByText('Only matching rows show')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Linked tickets' })).getByRole('listitem').textContent).toBe('ABC-9 · relates to · Story · In Progress: Export every column');
    cleanup();
    render(<TicketView context={context} text={null} downloads={{ downloaded: [], failed: [] }} />);
    expect(within(screen.getByRole('region', { name: 'Parent ABC-1' })).queryByText('Acceptance criteria')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Linked tickets' })).toBeNull();
  });

  it('a kept file the runner failed to download says so with the reason; before the runner reports, it is not downloaded yet', () => {
    const files = () => within(screen.getByRole('region', { name: 'Attachments' })).getAllByRole('listitem')[0]!.textContent;
    render(<TicketView context={context} text={null} downloads={{ downloaded: [], failed: [{ id: '1', reason: 'attachment 1: 502' }] }} />);
    expect(files()).toMatch(/a\.png.*Failed to download: attachment 1: 502/);
    expect(files()).not.toMatch(/Downloaded/);
    cleanup();
    render(<TicketView context={context} text={null} downloads={null} />);
    expect(files()).toMatch(/a\.png.*Not downloaded yet/);
  });

  it('a PDF or Word file says whether its text was read', () => {
    const docs = { ...JSON.parse(context), attachments: [
      { id: '5', ticket: 'ABC-2', source: 'ticket', filename: 'contract.pdf', mimeType: 'application/pdf', size: 10, kind: 'document', name: 'contract.pdf', skipped: null },
      { id: '6', ticket: 'ABC-2', source: 'ticket', filename: 'scan.pdf', mimeType: 'application/pdf', size: 10, kind: 'document', name: 'scan.pdf', skipped: null },
    ] };
    render(<TicketView context={JSON.stringify(docs)} text={null} downloads={{ downloaded: ['5', '6'], failed: [], noText: ['6'] }} />);
    const files = within(screen.getByRole('region', { name: 'Attachments' })).getAllByRole('listitem').map(li => li.textContent);
    expect(files).toEqual([
      expect.stringMatching(/contract\.pdf.*Downloaded · text read/),
      expect.stringMatching(/scan\.pdf.*Downloaded · no text in it \(a scan\?\)/),
    ]);
  });

  it('names the sub-tasks past the cap that were not read', () => {
    const more = { ...JSON.parse(context), moreChildren: [{ key: 'ABC-30', summary: 'Logout' }, { key: 'ABC-31', summary: '' }] };
    render(<TicketView context={JSON.stringify(more)} text={null} />);
    expect(screen.getByText('2 more sub-tasks not read: ABC-30 (Logout), ABC-31')).toBeTruthy();
  });

  it('shows the task text for a ticket that is not in Jira, and says when there is nothing', () => {
    render(<TicketView context={null} text={'Fix the export timeout'} />);
    expect(screen.getByText('Fix the export timeout')).toBeTruthy();
    cleanup();
    render(<TicketView context={null} text={null} />);
    expect(screen.getByText(/No ticket/)).toBeTruthy();
  });

  it('the files the operator added on New job come first, marked Added by you, with their download status', () => {
    const ctx = JSON.parse(context);
    ctx.attachments = [
      { id: 'u1', ticket: 'ABC-2', source: 'operator', filename: 'screen.png', mimeType: 'image/png', size: 10, kind: 'image', name: 'screen.png', skipped: null },
      ...ctx.attachments,
    ];
    render(<TicketView context={JSON.stringify(ctx)} text={null} downloads={{ downloaded: ['u1', '1'], failed: [] }} />);
    const files = within(screen.getByRole('region', { name: 'Attachments' })).getAllByRole('listitem').map(li => li.textContent);
    expect(files[0]).toMatch(/screen\.png.*Added by you.*Downloaded/);
    expect(files[1]).toMatch(/a\.png.*the ticket ABC-2/);
  });

  it('a task not in Jira shows its text and the files added on New job', () => {
    const ctx = JSON.stringify({ attachments: [
      { id: 'u1', ticket: 'LOCAL-1', source: 'operator', filename: 'notes.md', mimeType: 'text/markdown', size: 10, kind: 'text', name: 'notes.md', skipped: null },
    ] });
    render(<TicketView context={ctx} text={'Tidy the footer'} downloads={{ downloaded: [], failed: [{ id: 'u1', reason: '404' }] }} />);
    expect(screen.getByText('Tidy the footer')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Attachments' })).getByRole('listitem').textContent).toMatch(/notes\.md.*Added by you.*Failed to download: 404/);
  });
});
