// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { allowedActions, reduce, type JobEvent, type JobState } from '@runner-next/core';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const environments = [
  { name: 'UAT', browserCheck: 'operator', apps: [{ name: 'admin', command: 'pnpm admin:uat', port: 5055, path: '/', startTimeoutSeconds: 120, changedPaths: [] }] },
  { name: 'Dev', browserCheck: 'automatic', apps: [{ name: 'admin', command: 'pnpm admin:dev', port: 5055, path: '/', startTimeoutSeconds: 120, changedPaths: [] }] },
];
let job: JobState;
const commands: Array<[string, unknown]> = [];
const answers: Record<string, unknown> = {
  jobRounds: async () => ({ builds: 1, rounds: [], look: null }),
  job: async () => ({ job, allowedActions: allowedActions(job), gateSubject: job.headCommit ? `commit@${job.headCommit}` : null, phaseRuns: [], lease: null, workingCopy: 'kept', worktree: null, worktreeRemovedAt: null }),
  jobs: async () => ({ jobs: [job, { ...job, id: 'job-4031', ticketKey: 'ABC-4031' }], cards: {} }),
  repos: async () => [{ id: 'repo-1', name: 'Admin', profileRevision: 1, profile: { verify: [], environments, defaultEnvironment: 'UAT' } }],
  command: async (id: string, c: unknown) => { commands.push([id, c]); return { job }; },
  models: () => new Promise(() => {}),
};
vi.mock('../lib/api', async original => ({
  ...await original<typeof import('../lib/api')>(),
  api: new Proxy({}, { get: (_t, name: string) => answers[name] ?? (async () => []) }),
}));
vi.mock('../lib/sse', () => ({ streamJob: () => () => {} }));

const { JobPage } = await import('./JobPage');
afterEach(() => { cleanup(); commands.length = 0; });

const at = '2026-11-27T10:00:00.000Z';
const runner = { kind: 'runner' as const, id: 'r1' };
const ev = (body: Record<string, unknown>, phaseRunId: string | null = null) => ({ jobId: 'job-3811', at, actor: runner, phaseRunId, ...body }) as JobEvent;
const run = (phaseId: string, n: number, done: Record<string, unknown> = {}) => [
  ev({ type: 'phase.started', phaseId, attemptNo: 1 }, `pr${n}`), ev({ type: 'phase.succeeded', phaseId, ...done }, `pr${n}`),
];
/** A standard-ui job with a verified commit, its browser check just started. */
const atUiCheck = (): JobState => [
  ev({ type: 'job.created', ticketKey: 'ABC-3811', repoId: 'repo-1', templateId: 'standard-ui', prGate: true, config: { provider: 'claude', model: 'sonnet', reviewProvider: 'same', skills: [], capabilities: [], autoPush: false } }),
  ev({ type: 'preflight.passed', baseCommit: 'base', branch: 'runner/abc-3811' }),
  ev({ type: 'phase.started', phaseId: 'analysis', attemptNo: 1 }, 'pr1'),
  ev({ type: 'phase.output_submitted', output: 'plan', artifactId: 'a1', revision: 1 }, 'pr1'),
  ev({ type: 'phase.succeeded', phaseId: 'analysis' }, 'pr1'),
  ev({ type: 'gate.decided', gate: 'plan', decision: 'approve', subject: 'plan@1', note: '' }),
  ...run('implementation', 2), ...run('verification', 3, { headCommit: 'abc' }),
  ev({ type: 'phase.started', phaseId: 'ui_check', attemptNo: 1 }, 'pr4'),
].reduce<JobState | null>(reduce, null)!;
const then = (state: JobState, ...events: JobEvent[]) => events.reduce(reduce, state);

describe('a question on the job page (plan 75)', () => {
  const asked = ev({ type: 'question.asked', questionId: 'q1', question: 'Hide or show them?', options: ['Hide', 'Show'] }, 'pr4');
  const stored = (...events: JobEvent[]) => async () => events.map((event, i) => ({ seq: i + 1, event }));
  afterEach(() => { delete answers.events; });

  it('is asked back about from its box and from the chat box, and answered from its box', async () => {
    job = then(atUiCheck(), asked);
    answers.events = stored(asked);
    render(<JobPage id="job-3811" />);
    const box = within(await screen.findByRole('region', { name: 'The agent asks' }));
    fireEvent.change(box.getByRole('textbox'), { target: { value: 'What happens now?' } });
    fireEvent.click(box.getByRole('button', { name: 'Ask back' }));
    await waitFor(() => expect(commands).toEqual([['job-3811', { type: 'askBack', questionId: 'q1', body: 'What happens now?' }]]));
    const chat = screen.getByRole('textbox', { name: 'Message the agent' });
    fireEvent.change(chat, { target: { value: 'And later?' } });
    fireEvent.keyDown(chat, { key: 'Enter' });
    await waitFor(() => expect(commands[1]).toEqual(['job-3811', { type: 'askBack', questionId: 'q1', body: 'And later?' }]));
    fireEvent.click(box.getByRole('radio', { name: 'Hide' }));
    fireEvent.click(box.getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(commands[2]).toEqual(['job-3811', { type: 'answer', questionId: 'q1', answer: 'Hide' }]));
  });

  it('on a phone Retry is in More and not above the question', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    job = then(atUiCheck(), asked);
    answers.events = stored(asked);
    render(<JobPage id="job-3811" />);
    await screen.findByRole('region', { name: 'The agent asks' });
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'More' }).at(-1)!);
    const retry = within(await screen.findByRole('region', { name: 'Job actions' })).getByRole('button', { name: 'Retry' });
    expect(retry.className).not.toContain('bg-brand');
    vi.unstubAllGlobals();
  });

  it('stays on the page while the agent replies', async () => {
    const back = ev({ type: 'question.asked_back', questionId: 'q1', messageId: 'm1', body: 'What happens now?' });
    job = then(atUiCheck(), asked, back);
    answers.events = stored(asked, back);
    render(<JobPage id="job-3811" />);
    const box = within(await screen.findByRole('region', { name: 'The agent asks' }));
    expect(box.getByText('What happens now?')).toBeTruthy();
    expect(box.getByRole('status').textContent).toContain('The agent is replying');
  });
});

describe('JobPage', () => {
  it('a job waiting for its check in the operator\'s Chrome says the check starts by itself, with the apps bar and Continue without a browser check', async () => {
    job = then(atUiCheck(), ev({ type: 'phase.failed', phaseId: 'ui_check', reason: 'ui_check_by_operator', detail: 'waiting for the browser check of SHOP-4431 to finish' }, 'pr4'));
    render(<JobPage id="job-3811" />);
    const block = within(await screen.findByRole('region', { name: 'The check in your Chrome starts by itself' }));
    expect(block.getByText('Waiting for the browser check of SHOP-4431 to finish.')).toBeTruthy();
    const bar = within(await block.findByRole('region', { name: 'Apps' }));
    expect(bar.getByText('Try it on UAT')).toBeTruthy();
    expect(bar.getByRole('button', { name: 'Just run' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(bar.getByRole('button', { name: 'Continue without a browser check' }));
    await waitFor(() => expect(commands).toEqual([['job-3811', { type: 'skipUiCheck' }]]));
  });

  it('a check getting on by itself shows its step and the time on it, and the job does not say it waits for you', async () => {
    const jobs = answers.jobs;
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    job = then(atUiCheck(), ev({ type: 'phase.failed', phaseId: 'ui_check', reason: 'ui_check_by_operator' }, 'pr4'), ev({ type: 'terminal.attached', by: 'browser_check', purpose: 'ui_check' }));
    answers.jobs = async () => ({ jobs: [job], cards: { [job.id]: { title: null, now: null, diff: null, terminal: { agent: 'codex', openedAt: at, lastOutputAt: null } } } });
    try {
      render(<JobPage id="job-3811" />);
      const steps = within(await screen.findByRole('list', { name: 'Browser check steps' }));
      expect(steps.getAllByRole('listitem').find(li => li.getAttribute('aria-current') === 'step')!.textContent).toMatch(/^Starting Codex/);
      expect(steps.getByText(/App started/)).toBeTruthy();
      expect(screen.getAllByText('Browser check running').length).toBeGreaterThan(0);
      expect(screen.queryByText(/Waiting for you/)).toBeNull();
    } finally {
      answers.jobs = jobs;
      vi.unstubAllGlobals();
    }
  });

  it('a check that could not run says why and what to do, and Run and check in Chrome asks the runner to start it again', async () => {
    job = then(atUiCheck(), ev({ type: 'phase.failed', phaseId: 'ui_check', reason: 'ui_check_by_operator' }, 'pr4'),
      ev({ type: 'ui_check.blocked', reason: 'chrome_not_connected', detail: 'No browsers are connected' }));
    render(<JobPage id="job-3811" />);
    const block = within(await screen.findByRole('region', { name: 'Chrome is not connected' }));
    expect(block.getByRole('alert').textContent).toBe('Open Chrome, click the Claude icon and sign in, then press Run and check in Chrome. (No browsers are connected)');
    fireEvent.click(await block.findByRole('button', { name: 'Run and check in Chrome' }));
    await waitFor(() => expect(commands).toEqual([['job-3811', { type: 'attach', purpose: 'ui_check' }]]));
  });

  it('a job at the push approval has the apps bar where the Apps panel was, and no panel', async () => {
    job = then(atUiCheck(), ev({ type: 'phase.succeeded', phaseId: 'ui_check' }, 'pr4'), ...run('review', 5));
    expect(job).toMatchObject({ status: 'waiting', gate: 'push_gate' });
    render(<JobPage id="job-3811" />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'More' }))[0]!);
    const bar = within(await screen.findByRole('region', { name: 'Apps' }));
    expect(bar.getByText('Try it on UAT')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Check this change in your Chrome' })).toBeNull();
    for (const gone of ['Start changed apps', 'Stop all', 'Check UI with Claude', /^Start preview/]) expect(screen.queryByRole('button', { name: gone })).toBeNull();
    fireEvent.click(bar.getByRole('button', { name: 'Just run' }));
    await waitFor(() => expect(commands).toEqual([['job-3811', { type: 'previewStart', app: 'admin' }]]));
  });

  it('review comments at the PR approval take one line above the chat; the list is in its own section', async () => {
    const comment = (id: string, author: string, resolved = false) => ({ id, author, body: `Comment ${id}`, replies: [], resolved, createdAt: at });
    job = then(atUiCheck(), ev({ type: 'phase.succeeded', phaseId: 'ui_check' }, 'pr4'), ...run('review', 5),
      { ...ev({ type: 'gate.decided', gate: 'push_gate', decision: 'approve', subject: 'commit@abc', note: '' }), actor: { kind: 'user', id: 'alex' } } as JobEvent,
      ...run('push', 6, { prUrl: 'https://github.com/acme/admin/pull/7' }),
      ev({ type: 'pull_request.comments_read', comments: [comment('r1', 'Sam'), comment('r2', 'Lee'), comment('r3', 'Kim', true)] }));
    expect(job).toMatchObject({ status: 'waiting', gate: 'pr_gate' });
    render(<JobPage id="job-3811" />);
    const line = within(await screen.findByRole('region', { name: 'Review comments to send' }));
    expect(line.getByText('2 review comments on the pull request not sent to Fix')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Send Sam\'s comment to Fix' })).toBeNull();
    fireEvent.click(line.getByRole('button', { name: 'Review them' }));
    expect(await screen.findByRole('checkbox', { name: 'Send Sam\'s comment to Fix' })).toBeTruthy();
  });

  it('at the PR approval, the chat\'s offer is Send changes to Fix and starts a new round with its line', async () => {
    job = then(atUiCheck(), ev({ type: 'phase.succeeded', phaseId: 'ui_check' }, 'pr4'), ...run('review', 5),
      { ...ev({ type: 'gate.decided', gate: 'push_gate', decision: 'approve', subject: 'commit@abc', note: '' }), actor: { kind: 'user', id: 'alex' } } as JobEvent,
      ...run('push', 6, { prUrl: 'https://github.com/acme/admin/pull/7' }));
    expect(allowedActions(job)).toContain('continueJob');
    const change = 'Use the small green tick beside the title.';
    answers.activity = async () => [
      { seq: 1, phaseRunId: null, kind: 'text', payload: { text: 'Agreed.' }, at },
      { seq: 2, phaseRunId: null, kind: 'fix_offer', payload: { change, kind: 'fix' }, at },
    ];
    try {
      render(<JobPage id="job-3811" />);
      const chip = (await screen.findByText(`Sends: “${change}”`)).parentElement!;
      fireEvent.click(within(chip).getByRole('button', { name: 'Send changes to Fix' }));
      await waitFor(() => expect(commands).toEqual([['job-3811', { type: 'continueJob', body: change }]]));
    } finally {
      delete answers.activity;
    }
  });

  it('a browser check stopped by another job\'s app: Stop it and retry stops the app there, then retries here', async () => {
    job = then(atUiCheck(), ev({
      type: 'phase.failed', phaseId: 'ui_check', reason: 'preview_port_in_use', holder: { jobId: 'job-4031', app: 'admin' },
      detail: 'the admin app did not start: port 5055 is in use by the admin preview of job job-4031; stop it and start the preview again',
    }, 'pr4'));
    render(<JobPage id="job-3811" />);
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert.textContent).toBe('Port 5055 is used by the admin app of ABC-4031.Stop it and retry'));
    fireEvent.click(within(alert).getByRole('button', { name: 'Stop it and retry' }));
    await waitFor(() => expect(commands).toEqual([['job-4031', { type: 'previewStop', app: 'admin' }], ['job-3811', { type: 'retry' }]]));
  });

  it('a changed file\'s link opens the Changes tab at that file (plan 51)', async () => {
    job = atUiCheck();
    const set = { base: 'a', head: 'b', additions: 1, deletions: 0, truncated: false,
      files: [{ path: 'src/sum.mjs', status: 'modified', additions: 1, deletions: 0, binary: false, patch: '@@ -1 +1 @@\n-a\n+b', truncated: false }] };
    answers.artifacts = async () => [{ artifactId: 'd1', kind: 'diff', revision: 1 }];
    answers.artifact = async () => ({ content: JSON.stringify(set) });
    window.location.hash = '#/jobs/job-3811?file=src%2Fsum.mjs';
    Element.prototype.scrollIntoView ??= () => {};
    try {
      render(<JobPage id="job-3811" file="src/sum.mjs" />);
      await waitFor(() => expect(screen.getAllByRole('button', { name: /Changes/ }).some(b => b.getAttribute('aria-current') === 'page')).toBe(true));
      expect(document.querySelector('[data-path="src/sum.mjs"]')).toBeTruthy();
      expect(window.location.hash).toBe('#/jobs/job-3811');
    } finally {
      delete answers.artifacts;
      delete answers.artifact;
    }
  });

  it('a job made from your session says so, with a link back to the session', async () => {
    job = atUiCheck();
    const plain = answers.job!;
    answers.job = async () => ({ ...(await (plain as () => Promise<object>)()), fromSession: { id: 's1', title: 'Refund sprint' } });
    try {
      render(<JobPage id="job-3811" />);
      const link = await screen.findByRole('link', { name: 'Refund sprint' });
      expect(link.getAttribute('href')).toBe('#/sessions/s1');
    } finally { answers.job = plain; }
  });
});

describe('the job page on a wide window (plan 74)', () => {
  const wide = async (state: JobState, check: () => Promise<void>) => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    localStorage.clear();
    job = state;
    try {
      render(<JobPage id="job-3811" />);
      await check();
    } finally { vi.unstubAllGlobals(); }
  };

  it('the push approval is one card at the top, and See the changes opens them; Ticket, Terminal, History and Job settings are under More', () =>
    wide(then(atUiCheck(), ev({ type: 'phase.succeeded', phaseId: 'ui_check' }, 'pr4'), ...run('review', 5)), async () => {
      const card = within(await screen.findByRole('region', { name: 'Your turn: the change is ready to push' }));
      expect(screen.getAllByRole('button', { name: 'Approve push' })).toHaveLength(1);
      expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Plan', 'Changes', 'Proof']);
      expect(screen.getByRole('tab', { name: 'Proof' }).getAttribute('aria-selected')).toBe('true');
      fireEvent.click(card.getByRole('button', { name: 'See the changes' }));
      expect(screen.getByRole('tab', { name: 'Changes' }).getAttribute('aria-selected')).toBe('true');
      fireEvent.keyDown(screen.getByRole('button', { name: 'More' }), { key: 'Enter' });
      expect((await screen.findAllByRole('menuitem')).map(m => m.textContent)).toEqual(['Ticket', 'Terminal', 'History', 'Job settings']);
      fireEvent.click(screen.getByRole('menuitem', { name: 'History' }));
      expect(await screen.findByRole('button', { name: 'More: History' })).toBeTruthy();
      expect(screen.getByRole('tabpanel', { name: 'History' })).toBeTruthy();
    }));

  it('a stop has its Retry on the card only', () =>
    wide(then(atUiCheck(), ev({ type: 'phase.failed', phaseId: 'ui_check', reason: 'preview_port_in_use', detail: 'the admin app did not start: port 5055 is in use by pid 4411 (node); stop it and start the preview again' }, 'pr4')), async () => {
      expect(await screen.findByRole('region', { name: 'Stopped at UI check' })).toBeTruthy();
      expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    }));
});
