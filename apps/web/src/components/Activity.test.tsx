// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { ActivityStream, type FixOffer, DownloadTimeline, Timeline, browserChecks, operatorMessages } from './Activity';
import type { StoredEvent, ActivityItem } from '../lib/api';

afterEach(cleanup);

const ev = (seq: number, at: string, body: Record<string, unknown>) =>
  ({ seq, event: { jobId: 'j', at, actor: { kind: 'user', id: 'alex' }, phaseRunId: null, ...body } }) as unknown as StoredEvent;

describe('operator messages in the activity stream', () => {
  it('shows what the operator sent, in time order with the agent\'s output, and whether it was delivered', () => {
    const events = [
      ev(1, '2026-11-24T10:00:01Z', { type: 'message.queued', messageId: 'm1', body: 'use the Shared DataGrid' }),
      ev(2, '2026-11-24T10:00:03Z', { type: 'message.delivered', messageId: 'm1' }),
      ev(3, '2026-11-24T10:00:05Z', { type: 'message.queued', messageId: 'm2', body: 'also add a test' }),
    ];
    const items: ActivityItem[] = [
      { seq: 1, phaseRunId: null, kind: 'text', payload: { text: 'Reading the page' }, at: '2026-11-24T10:00:00Z' },
      { seq: 2, phaseRunId: null, kind: 'text', payload: { text: 'Switching to DataGrid' }, at: '2026-11-24T10:00:04Z' },
    ];
    render(<ActivityStream items={items} messages={operatorMessages(events)} />);
    const text = document.body.textContent!;
    expect(text.indexOf('Reading the page')).toBeLessThan(text.indexOf('use the Shared DataGrid'));
    expect(text.indexOf('use the Shared DataGrid')).toBeLessThan(text.indexOf('Switching to DataGrid'));
    expect(screen.getByText(/delivered to the agent/)).toBeTruthy();
    expect(screen.getByText(/waiting: the agent gets it/)).toBeTruthy();
  });
});

describe('a message sent back to fix', () => {
  it('carries a Sent back to fix tag, and the timeline says the job went to Fix', () => {
    const events = [
      ev(1, '2026-11-25T11:16:00Z', { type: 'message.queued', messageId: 'm1', body: 'why a div?' }),
      ev(2, '2026-11-25T11:17:00Z', { type: 'job.sent_back', body: 'Change all three' }),
      ev(3, '2026-11-25T11:17:00Z', { type: 'message.queued', messageId: 'm2', body: 'Change all three' }),
    ];
    const messages = operatorMessages(events);
    expect(messages.map(m => [m.body, m.sentBack])).toEqual([['why a div?', false], ['Change all three', true]]);
    render(<ActivityStream items={[]} messages={messages} />);
    expect(screen.getAllByText('Sent back to fix')).toHaveLength(1);
  });
});

describe('comments sent back to fix', () => {
  const comments = [
    { id: 'c1', file: 'src/Log.tsx', startLine: 12, endLine: 13, commit: 'abc', quote: '<div>', body: 'Drop the wrapper div' },
    { id: 'c2', file: 'src/api.ts', startLine: 40, endLine: 40, commit: 'abc', quote: 'return x;', body: 'Name x' },
  ];

  it('one chat message says how many and lists them, with the words from the box when there were any', () => {
    const withNote = [
      ev(1, '2026-11-26T11:17:00Z', { type: 'job.sent_back', body: 'keep it short', comments, batchId: 'm2' }),
      ev(2, '2026-11-26T11:17:00Z', { type: 'message.queued', messageId: 'm2', body: 'keep it short' }),
    ];
    expect(operatorMessages(withNote)).toEqual([expect.objectContaining({ body: 'keep it short', sentBack: true, comments })]);
    const alone = [ev(1, '2026-11-26T11:17:00Z', { type: 'job.sent_back', body: '', comments, batchId: 'm3' })];
    expect(operatorMessages(alone)).toEqual([expect.objectContaining({ id: 'm3', body: '', sentBack: true, delivered: true, comments })]);
    render(<ActivityStream items={[]} messages={operatorMessages(alone)} />);
    expect(screen.getByText('Sent back to fix · 2 comments')).toBeTruthy();
    expect(screen.getByText('src/Log.tsx:12-13')).toBeTruthy();
    expect(screen.getByText('Name x')).toBeTruthy();
    cleanup();
    render(<Timeline events={alone} />);
    expect(screen.getByText(/to Fix with the work kept, with 2 comments/)).toBeTruthy();
  });
});

describe('a job continued after the push', () => {
  it('the request shows in the chat with its round, and the timeline marks the round and who asked', () => {
    const events = [
      ev(1, '2026-11-26T09:00:00Z', { type: 'job.continued', body: 'Rename the button to Save', round: 2 }),
      ev(2, '2026-11-26T09:00:01Z', { type: 'pull_request.checked', state: 'open', actor: { kind: 'runner', id: 'mac' } }),
    ];
    const messages = operatorMessages(events);
    expect(messages).toEqual([expect.objectContaining({ body: 'Rename the button to Save', by: 'alex', delivered: true, round: 2 })]);
    render(<ActivityStream items={[]} messages={messages} />);
    expect(screen.getByText('Round 2 · Changes sent to Fix')).toBeTruthy();
    cleanup();
    render(<Timeline events={events} />);
    expect(screen.getByText('Round 2, asked by alex: "Rename the button to Save"')).toBeTruthy();
    expect(screen.getByText('the pull request is open')).toBeTruthy();
  });

  it('review comments sent with no note show as the round, and the timeline counts them and the read', () => {
    const comment = { id: 't1', author: 'sam', body: 'Use a constant', replies: [], resolved: false, createdAt: '2026-11-26T08:00:00Z' };
    const events = [
      ev(1, '2026-11-26T08:55:00Z', { type: 'pull_request.comments_read', comments: [comment, { ...comment, id: 't2', resolved: true }], actor: { kind: 'runner', id: 'mac' } }),
      ev(2, '2026-11-26T09:00:00Z', { type: 'job.continued', body: '', round: 2, prComments: [comment], replyOnPr: false }),
    ];
    const messages = operatorMessages(events);
    expect(messages).toEqual([expect.objectContaining({ body: '', round: 2, prComments: 1 })]);
    render(<ActivityStream items={[]} messages={messages} />);
    expect(screen.getByText('Round 2 · 1 review comment from the pull request sent to Fix')).toBeTruthy();
    cleanup();
    render(<Timeline events={events} />);
    expect(screen.getByText('Round 2, asked by alex: 1 review comment, no replies on the pull request')).toBeTruthy();
    expect(screen.getByText(/read 2 review comments on the pull request, 1 open/)).toBeTruthy();
  });

  it('a merged pull request ends the round, and the timeline says to start a new job', () => {
    render(<Timeline events={[ev(1, '2026-11-26T09:00:01Z', { type: 'pull_request.checked', state: 'merged' })]} />);
    expect(screen.getByText('the pull request was merged')).toBeTruthy();
  });
});

describe('a job the browser check sent to Fix', () => {
  it('the timeline names the failures and the round', () => {
    render(<Timeline events={[ev(1, '2026-11-25T11:17:00Z', { type: 'job.sent_back', body: 'x', browserCheck: { failed: 2, round: 1, maxRounds: 2 }, actor: { kind: 'system', id: 'browser_check' } })]} />);
    expect(screen.getByText('Browser check failed 2 criteria: sent to Fix (round 1 of 2)')).toBeTruthy();
  });
});

describe('tool calls in the activity stream', () => {
  const at = (s: number) => `2026-11-24T10:00:0${s}Z`;
  const items: ActivityItem[] = [
    { seq: 1, phaseRunId: null, kind: 'text', payload: { text: 'Let me look' }, at: at(0) },
    { seq: 2, phaseRunId: null, kind: 'tool_use', payload: { id: 't1', name: 'Read', input: { file_path: '/w/src/pages/JobPage.tsx' } }, at: at(1) },
    { seq: 3, phaseRunId: null, kind: 'tool_result', payload: { id: 't1', ok: true }, at: at(2) },
    { seq: 4, phaseRunId: null, kind: 'tool_use', payload: { id: 't2', name: 'Grep', input: { pattern: 'ActivityStream' } }, at: at(3) },
    { seq: 5, phaseRunId: null, kind: 'tool_result', payload: { id: 't2', ok: true }, at: at(4) },
  ];

  it('folds a run of calls into one summary line that lists each call when opened', () => {
    render(<ActivityStream items={items} />);
    const summary = screen.getByRole('button', { name: /Read a file, ran a search/ });
    expect(screen.queryByText('pages/JobPage.tsx')).toBeNull();
    fireEvent.click(summary);
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('src/pages/JobPage.tsx')).toBeTruthy();
    expect(screen.getByText('ActivityStream')).toBeTruthy();
  });

  it('shows phase tools as their own step', () => {
    render(<ActivityStream items={[...items,
      { seq: 6, phaseRunId: null, kind: 'tool_use', payload: { id: 't3', name: 'submit_plan', input: {} }, at: at(5) },
      { seq: 7, phaseRunId: null, kind: 'tool_result', payload: { id: 't3', ok: true }, at: at(6) }]} />);
    expect(screen.getByText(/Submitted the plan/)).toBeTruthy();
  });
});

describe('what the agent is doing, at the end of the conversation', () => {
  it('shows the line, the tool in use and the seconds since it started, ticking', async () => {
    const since = new Date(Date.now() - 6_000).toISOString();
    render(<ActivityStream items={[]} work={{ label: 'Claude is replying', since, tool: 'Read src/a.ts' }} />);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Claude is replying');
    expect(status.textContent).toContain('Read src/a.ts');
    expect(status.textContent).toMatch(/\D6s/);
    await waitFor(() => expect(status.textContent).toMatch(/\D7s/), { timeout: 2500 });
  });

  it('shows nothing when nothing is in flight', () => {
    render(<ActivityStream items={[]} work={null} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('a step the agent never finished', () => {
  const ask: ActivityItem = { seq: 1, phaseRunId: 'p1', kind: 'tool_use', payload: { id: 't1', name: 'mcp__runner__ask_operator', input: { question: 'Which grid should I use?' } }, at: '2026-11-26T10:00:00Z' };

  it('spins while its phase run runs', () => {
    render(<ActivityStream items={[ask]} stoppedBy={() => null} />);
    expect(screen.getByLabelText('running')).toBeTruthy();
    expect(screen.getByText('Asked you a question')).toBeTruthy();
  });

  it('once the job was cancelled, says it was not answered and shows the question, without a spinner', () => {
    render(<ActivityStream items={[ask]} stoppedBy={() => 'cancelled'} />);
    expect(screen.queryByLabelText('running')).toBeNull();
    expect(screen.getByText(/Asked you a question · not answered: the job was cancelled/)).toBeTruthy();
    expect(screen.getByText('Which grid should I use?')).toBeTruthy();
  });

  it('once the phase stopped, other steps say stopped', () => {
    const plan = { ...ask, payload: { id: 't1', name: 'submit_plan', input: {} } };
    render(<ActivityStream items={[ask, { ...plan, seq: 2 }]} stoppedBy={() => 'stopped'} />);
    expect(screen.getByText(/not answered: the phase stopped/)).toBeTruthy();
    expect(screen.getByText(/Submitted the plan · stopped/)).toBeTruthy();
  });
});

describe('files the operator sent', () => {
  const shot = { id: 'up-1', name: 'screen.png', kind: 'image', size: 2048, mimeType: 'image/png' };
  const notes = { id: 'up-2', name: 'notes.md', kind: 'text', size: 300, mimeType: 'text/markdown' };

  it('a message shows thumbnails fetched with the token; a click opens the image large; a text file downloads', async () => {
    const events = [ev(1, '2026-11-26T10:00:00Z', { type: 'message.queued', messageId: 'm1', body: 'like this', attachments: [shot, notes] })];
    const messages = operatorMessages(events);
    expect(messages[0]).toMatchObject({ jobId: 'j', attachments: [shot, notes] });
    const loadUpload = vi.fn(async (_job: string, id: string) => `blob:${id}`);
    render(<ActivityStream items={[]} messages={messages} loadUpload={loadUpload} />);
    const thumb = await screen.findByRole('img', { name: 'screen.png' });
    expect((thumb as HTMLImageElement).src).toBe('blob:up-1');
    expect(loadUpload).toHaveBeenCalledWith('j', 'up-1');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: 'Download notes.md' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(loadUpload).toHaveBeenCalledWith('j', 'up-2');
    click.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Open screen.png' }));
    const dialog = await screen.findByRole('dialog');
    expect((dialog.querySelector('img') as HTMLImageElement).src).toBe('blob:up-1');
  });

  it('a send back to fix with only files, a continue round and an answer show their files', () => {
    const events = [
      ev(1, '2026-11-26T10:00:00Z', { type: 'question.answered', questionId: 'q1', answer: 'this' }),
      ev(2, '2026-11-26T10:00:00Z', { type: 'message.queued', messageId: 'answer-q1', body: 'this', attachments: [notes] }),
      ev(3, '2026-11-26T10:01:00Z', { type: 'job.sent_back', body: '', attachments: [shot] }),
      ev(4, '2026-11-26T10:02:00Z', { type: 'job.sent_back', body: 'fix', attachments: [notes] }),
      ev(5, '2026-11-26T10:02:00Z', { type: 'message.queued', messageId: 'm5', body: 'fix' }),
      ev(6, '2026-11-26T10:03:00Z', { type: 'job.continued', body: 'more', round: 2, attachments: [shot] }),
    ];
    expect(operatorMessages(events).map(m => [m.body, m.sentBack, m.attachments?.map(a => a.id)])).toEqual([
      ['this', false, ['up-2']], ['', true, ['up-1']], ['fix', true, ['up-2']], ['more', false, ['up-1']],
    ]);
  });
});

describe('browser check results in the activity', () => {
  const check = (over: Record<string, unknown> = {}) => JSON.stringify({
    source: 'headless', url: 'http://localhost:5055/en', commit: 'abc123', checkedAt: '2026-11-26T10:05:00Z', environment: 'Local',
    summary: 'Search works. The reject dialog closes at once.',
    criteria: [
      { criterion: 'Search needs both dates', status: 'passed', observed: 'Search stays disabled until both dates are set', screenshots: [{ fileId: 'f1', name: 'dates.png' }] },
      { criterion: 'Reject asks for a reason', status: 'failed', observed: 'The dialog closes at once without asking for anything', screenshots: [{ fileId: 'f2', name: 'reject.png' }] },
      { criterion: 'Export works for admins', status: 'not_checked', observed: 'No admin login', screenshots: [] },
      { criterion: 'Uses the shared Alert', status: 'code_level', observed: 'for the reviewer', screenshots: [] },
    ],
    screenshots: [{ fileId: 'g1', name: 'overview.png' }],
    ...over,
  });
  const nothing = (source: string) => check({ source, summary: 'The app did not load: connection refused. Nothing else was tried.', screenshots: undefined, criteria: [
    { criterion: 'Search needs both dates', status: 'not_checked', observed: 'page did not load', screenshots: [] },
    { criterion: 'Reject asks for a reason', status: 'not_checked', observed: 'page did not load', screenshots: [] },
  ] });

  it('finds each recorded check: the UI check phase\'s output and a check sent from Claude or the operator', () => {
    const events = [
      ev(1, '2026-11-26T10:00:00Z', { type: 'phase.output_submitted', output: 'plan', artifactId: 'p1', revision: 1 }),
      ev(2, '2026-11-26T10:05:00Z', { type: 'phase.output_submitted', output: 'ui_check', artifactId: 'a1', revision: 1 }),
      ev(3, '2026-11-26T10:09:00Z', { type: 'ui_check.recorded', artifactId: 'a2', commit: 'abc123', passed: 1, failed: 0, notChecked: 0 }),
    ];
    expect(browserChecks(events)).toEqual([{ key: 'uc2', at: '2026-11-26T10:05:00Z', artifactId: 'a1' }, { key: 'uc3', at: '2026-11-26T10:09:00Z', artifactId: 'a2' }]);
  });

  it('shows a card after the check, in time order: the tally, environment and source, each criterion with its mark and what was seen, and the screenshots', async () => {
    const items: ActivityItem[] = [
      { seq: 1, phaseRunId: null, kind: 'text', payload: { text: 'Opening the app' }, at: '2026-11-26T10:00:00Z' },
      { seq: 2, phaseRunId: null, kind: 'text', payload: { text: 'Starting the review' }, at: '2026-11-26T10:06:00Z' },
    ];
    const loadArtifact = vi.fn(async () => check());
    const loadFile = vi.fn(async (a: string, f: string) => `blob:${a}/${f}`);
    render(<ActivityStream items={items} checks={[{ key: 'uc1', at: '2026-11-26T10:05:00Z', artifactId: 'a1' }]} loadArtifact={loadArtifact} loadFile={loadFile} />);
    const card = await screen.findByRole('region', { name: 'Browser check' });
    expect(loadArtifact).toHaveBeenCalledWith('a1');
    expect(within(card).getByText('Browser check: 1 of 3 passed')).toBeTruthy();
    expect(card.textContent).toMatch(/1 failed · 1 not checked · Local · headless browser/);
    const text = document.body.textContent!;
    expect(text.indexOf('Opening the app')).toBeLessThan(text.indexOf('Browser check: 1 of 3'));
    expect(text.indexOf('Browser check: 1 of 3')).toBeLessThan(text.indexOf('Starting the review'));
    const rows = within(within(card).getByRole('list', { name: 'Criteria' })).getAllByRole('listitem');
    expect(rows.map(r => r.textContent!.slice(0, 1))).toEqual(['✓', '✗', '–', '–']);
    const seen = within(rows[1]!).getByRole('button', { name: /closes at once/ });
    expect(seen.className).toMatch(/line-clamp-2/);
    fireEvent.click(seen);
    expect(seen.getAttribute('aria-expanded')).toBe('true');
    expect(seen.className).not.toMatch(/line-clamp-2/);
    await waitFor(() => expect(within(card).getAllByRole('img').map(i => i.getAttribute('alt'))).toEqual(['dates.png', 'reject.png', 'overview.png']));
    expect(loadFile).toHaveBeenCalledWith('a1', 'f2');
    fireEvent.click(within(card).getByRole('button', { name: 'Open reject.png' }));
    expect((await screen.findByRole('dialog')).querySelector('img')!.getAttribute('src')).toBe('blob:a1/f2');
  });

  it('names the app beside a criterion that was checked on one', async () => {
    const withApps = check({ screenshots: undefined, criteria: [
      { criterion: 'Search needs both dates', app: 'admin', status: 'passed', observed: 'ok', screenshots: [] },
      { criterion: 'Reject asks for a reason', status: 'failed', observed: 'closes at once', screenshots: [] },
    ] });
    render(<ActivityStream items={[]} checks={[{ key: 'uc1', at: '2026-11-26T10:05:00Z', artifactId: 'a1' }]} loadArtifact={async () => withApps} loadFile={vi.fn()} />);
    const rows = within(within(await screen.findByRole('region', { name: 'Browser check' })).getByRole('list', { name: 'Criteria' })).getAllByRole('listitem');
    expect(rows[0]!.textContent).toMatch(/Search needs both dates · admin/);
    expect(rows[1]!.textContent).not.toMatch(/ · /);
  });

  it('a headless check that reached nothing is one line with the first sentence of its summary', async () => {
    render(<ActivityStream items={[]} checks={[{ key: 'uc1', at: '2026-11-26T10:05:00Z', artifactId: 'a1' }]} loadArtifact={async () => nothing('headless')} loadFile={vi.fn()} />);
    expect(await screen.findByText('Browser check could not reach the app: The app did not load: connection refused.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Browser check' })).toBeNull();
  });

  it('a check with Claude always shows the card, even when nothing was checked', async () => {
    render(<ActivityStream items={[]} checks={[{ key: 'uc1', at: '2026-11-26T10:05:00Z', artifactId: 'a1' }]} loadArtifact={async () => nothing('claude-in-chrome')} loadFile={vi.fn()} />);
    const card = await screen.findByRole('region', { name: 'Browser check' });
    expect(card.textContent).toMatch(/Browser check: 0 of 2 passed/);
    expect(card.textContent).toMatch(/2 not checked · Local · Claude in Chrome/);
    expect(screen.queryByText(/could not reach the app/)).toBeNull();
  });
});

describe('downloading the timeline', () => {
  it('saves every event as <ticket>-timeline.json, oldest first, with the summary the tab shows', async () => {
    const events = [
      ev(2, '2026-11-26T09:00:01Z', { type: 'pull_request.checked', state: 'open', actor: { kind: 'runner', id: 'mac' } }),
      ev(1, '2026-11-26T09:00:00Z', { type: 'job.continued', body: 'Rename the button to Save', round: 2 }),
    ];
    let blob: Blob | undefined;
    URL.createObjectURL = vi.fn((b: Blob) => { blob = b; return 'blob:timeline'; });
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('SHOP-1-timeline.json');
      expect(this.href).toBe('blob:timeline');
    });
    render(<DownloadTimeline ticketKey="SHOP-1" events={events} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download timeline' }));
    expect(click).toHaveBeenCalledOnce();
    const file = JSON.parse(await new Promise<string>(done => { const r = new FileReader(); r.onload = () => done(r.result as string); r.readAsText(blob!); }));
    expect(file.ticketKey).toBe('SHOP-1');
    expect(file.events.map((e: { seq: number }) => e.seq)).toEqual([1, 2]);
    expect(file.events[1]).toMatchObject({ seq: 2, at: '2026-11-26T09:00:01Z', type: 'pull_request.checked', actor: 'runner:mac', summary: 'the pull request is open' });
    expect(file.events[1].event.state).toBe('open');
    click.mockRestore();
  });

  it('is disabled while there are no events', () => {
    render(<DownloadTimeline ticketKey="SHOP-1" events={[]} />);
    expect((screen.getByRole('button', { name: 'Download timeline' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('links in the operator\'s own messages (plan 46)', () => {
  it('links the tickets and addresses the operator wrote, and nothing without the addresses', async () => {
    const { LinksContext } = await import('../lib/links');
    const events = [ev(1, '2026-12-10T10:00:00Z', { type: 'message.queued', messageId: 'm1', body: 'Same as EST-3790? See https://example.com/x.' })];
    const links = { jira: 'https://acme.atlassian.net', projects: ['EST'], code: null, branch: null };
    render(<LinksContext.Provider value={links}><ActivityStream items={[]} messages={operatorMessages(events)} /></LinksContext.Provider>);
    expect(screen.getByRole('link', { name: 'EST-3790' }).getAttribute('href')).toBe('https://acme.atlassian.net/browse/EST-3790');
    expect(screen.getByRole('link', { name: 'https://example.com/x' })).toBeTruthy();
    cleanup();
    render(<ActivityStream items={[]} messages={operatorMessages(events)} />);
    expect(screen.queryByRole('link', { name: 'EST-3790' })).toBeNull();
  });
});

describe('Send to fix under the reply that offers it (plan 46)', () => {
  const change = 'Right-align totals on phones; rename the column to Refund amount.';
  const items: ActivityItem[] = [
    { seq: 1, phaseRunId: null, kind: 'text', payload: { text: 'That is a change to RefundTable.tsx.' }, at: '2026-12-10T10:00:02Z' },
    { seq: 2, phaseRunId: null, kind: 'fix_offer', payload: { change }, at: '2026-12-10T10:00:03Z' },
  ];
  const asked = [ev(1, '2026-12-10T10:00:01Z', { type: 'message.queued', messageId: 'm1', body: 'Right-align them on the phone too' })];
  const offer = (over: Partial<FixOffer> = {}): FixOffer => ({ fix: vi.fn(async () => {}), plan: vi.fn(async () => {}), ...over });

  it('shows the chip with its line; Send to fix sends the line', async () => {
    const o = offer();
    render(<ActivityStream items={items} messages={operatorMessages(asked)} fixOffer={o} />);
    expect(screen.getByText(/Right-align totals on phones/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send to fix' }));
    await waitFor(() => expect(o.fix).toHaveBeenCalledWith(change));
  });

  it('Edit turns the line into a box right there; Edit is disabled while editing, Cancel puts the line back, an empty box cannot be sent', async () => {
    const o = offer();
    render(<ActivityStream items={items} messages={operatorMessages(asked)} fixOffer={o} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Editing what will be sent' }) as HTMLTextAreaElement;
    expect(box.value).toBe(change);
    expect((screen.getByRole('button', { name: 'Editing…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: '' } });
    expect((screen.getByRole('button', { name: 'Send to fix' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(/Right-align totals on phones/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Editing what will be sent' }), { target: { value: 'Only right-align the totals.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to fix' }));
    await waitFor(() => expect(o.fix).toHaveBeenCalledWith('Only right-align the totals.'));
  });

  it('is gone when Send back to fix is not allowed, or once the operator wrote again', () => {
    render(<ActivityStream items={items} messages={operatorMessages(asked)} fixOffer={offer({ fix: null })} />);
    expect(screen.queryByRole('button', { name: 'Send to fix' })).toBeNull();
    cleanup();
    const later = [...asked, ev(3, '2026-12-10T10:00:09Z', { type: 'message.queued', messageId: 'm2', body: 'and the header?' })];
    render(<ActivityStream items={items} messages={operatorMessages(later)} fixOffer={offer()} />);
    expect(screen.queryByRole('button', { name: 'Send to fix' })).toBeNull();
  });

  it('only the newest offer has the chip', () => {
    const two: ActivityItem[] = [...items, { seq: 3, phaseRunId: null, kind: 'fix_offer', payload: { change: 'Only the header.' }, at: '2026-12-10T10:00:05Z' }];
    render(<ActivityStream items={two} messages={operatorMessages(asked)} fixOffer={offer()} />);
    expect(screen.getAllByRole('button', { name: 'Send to fix' })).toHaveLength(1);
    expect(screen.getByText(/Only the header\./)).toBeTruthy();
    expect(screen.queryByText(/Right-align totals on phones/)).toBeNull();
  });
});

describe('Update the plan under the reply that offers it (plan 48)', () => {
  const change = 'Show the rejection reason for rejected refunds (ticket criterion 4).';
  const items: ActivityItem[] = [
    { seq: 1, phaseRunId: null, kind: 'text', payload: { text: 'The plan has no step for it.' }, at: '2026-12-10T10:00:02Z' },
    { seq: 2, phaseRunId: null, kind: 'fix_offer', payload: { change, kind: 'plan' }, at: '2026-12-10T10:00:03Z' },
  ];
  const asked = [ev(1, '2026-12-10T10:00:01Z', { type: 'message.queued', messageId: 'm1', body: 'The plan missed the rejection reason' })];

  it('shows both chips, not Send to fix; each sends the line with where the job goes next', async () => {
    const o: FixOffer = { fix: vi.fn(async () => {}), plan: vi.fn(async () => {}) };
    render(<ActivityStream items={items} messages={operatorMessages(asked)} fixOffer={o} />);
    expect(screen.queryByRole('button', { name: 'Send to fix' })).toBeNull();
    expect(screen.getByText(/Adds: “Show the rejection reason/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Update the plan' }));
    await waitFor(() => expect(o.plan).toHaveBeenCalledWith(change, 'approve'));
    fireEvent.click(screen.getByRole('button', { name: 'Update the plan and fix' }));
    await waitFor(() => expect(o.plan).toHaveBeenCalledWith(change, 'fix'));
  });

  it('Edit edits the line in place and both chips send the edited text', async () => {
    const o: FixOffer = { fix: null, plan: vi.fn(async () => {}) };
    render(<ActivityStream items={items} messages={operatorMessages(asked)} fixOffer={o} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Editing what will be added' }), { target: { value: 'Show the reason; Not recorded when empty.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update the plan and fix' }));
    await waitFor(() => expect(o.plan).toHaveBeenCalledWith('Show the reason; Not recorded when empty.', 'fix'));
  });

  it('is gone where the plan cannot be updated', () => {
    render(<ActivityStream items={items} messages={operatorMessages(asked)} fixOffer={{ fix: vi.fn(), plan: null }} />);
    expect(screen.queryByRole('button', { name: 'Update the plan' })).toBeNull();
  });
});
