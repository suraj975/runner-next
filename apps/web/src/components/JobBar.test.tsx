// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { ActionName, JobState } from '@runner-next/core';

vi.mock('../lib/api', async original => ({ ...await original<object>(), api: { ticketTools: async () => ({ tools: [{ id: 'jira', connected: true }], nextName: 'TASK-1' }) } }));
const { DecisionStrip, JobTitleLine, StepRail } = await import('./JobBar');
const { TurnCard } = await import('./TurnCard');
const { Composer } = await import('./Composer');
const { JobSidebar } = await import('./JobSidebar');

afterEach(cleanup);
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const job = (over: Partial<JobState> = {}) => ({
  id: 'j1', ticketKey: 'DEMO-4474', alsoCovers: [], repoId: 'admin', templateId: 'standard', prGate: true, status: 'waiting', phase: 'plan', gate: 'plan', reason: null, reasonDetail: null, pendingQuestionId: null, planReadiness: 'ready', prComments: [], prCommentRounds: [],
  lastFailureFingerprint: {}, branch: 'runner/demo-4474-05791606', prUrl: null, prState: null, prClosed: null, planRevision: 2, replying: false, terminal: null,
  config: { autoApprovePlan: false, autoPush: false }, ...over,
}) as unknown as JobState;

const titleLine = (over: Partial<Parameters<typeof JobTitleLine>[0]> = {}) => {
  const props = {
    job: job(), title: '[Admin Portal] Export: include every grid column', project: 'Partner portal', model: 'Opus 5.6', links: null, connected: true, diff: { files: 4, additions: 105, deletions: 10 },
    worktree: null, worktreeRemovedAt: null, editor: 'vscode' as const, onEditor: vi.fn(), allowed: ['decideGate', 'attach', 'rewind', 'cancel'] as ActionName[],
    send: vi.fn(async () => {}), focus: false, onFocus: vi.fn(), ...over,
  };
  render(<JobTitleLine {...props} />);
  return props;
};

const strip = (j: JobState, allowed: ActionName[], over: Record<string, unknown> = {}) => {
  const send = vi.fn(async () => {});
  render(<DecisionStrip job={j} allowed={allowed} gateSubject="plan@2" status="" send={send} workingCopy="kept" {...over} />);
  return { send };
};
const card = (j: JobState, allowed: ActionName[], over: Partial<Parameters<typeof TurnCard>[0]> = {}) => {
  const send = vi.fn(async () => {});
  const onOpen = vi.fn();
  const { container } = render(<TurnCard job={j} jobs={[]} allowed={allowed} gateSubject="plan@2" summary={[{ ok: null, text: 'Plan revision 2' }]} send={send} addTicket={vi.fn(async () => {})} onOpen={onOpen} {...over} />);
  return { send, onOpen, container };
};

describe('the steps of a job in one line (board 41)', () => {
  const pushGate = () => job({ status: 'waiting', phase: 'push_gate', gate: 'push_gate' });
  const rail = (j: JobState, allowed: ActionName[] = ['rewind']) => {
    const send = vi.fn(async () => {});
    render(<StepRail job={j} allowed={allowed} send={send} />);
    return send;
  };

  it('the step rail names every step and its state', () => {
    rail(job({ status: 'running', phase: 'implementation', gate: null, lastFailureFingerprint: { verification: 'f' } }));
    const items = within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('listitem').map(li => li.getAttribute('aria-label'));
    expect(items.slice(0, 4)).toEqual(['Analysis: done', 'Plan approval: done', 'Implementation: now', 'Verification: failed last time']);
    expect(items.at(-1)).toBe('PR approval: to do');
  });

  it('a browser check is working while it runs by itself, and waits for you when it is yours to do; it has not stopped (plan 71)', () => {
    const at = (over: object) => {
      cleanup();
      rail(job({ templateId: 'standard-ui', status: 'needs_input', phase: 'ui_check', gate: null, reason: 'ui_check_by_operator', ...over }));
      return screen.getByText(/UI check ·/).textContent;
    };
    expect(at({ uiCheckAutoStart: 'due' })).toBe('● UI check · working');
    expect(at({ uiCheckAutoStart: 'started', terminal: { by: 'system', purpose: 'ui_check' } })).toBe('● UI check · working');
    expect(at({ uiCheckAutoStart: null })).toBe('● UI check · your turn');
    expect(at({ reason: 'attempts_exhausted' })).toBe('● UI check · stopped');
  });

  it('a job with the PR approval shows it as the last step, current after the push; a job from before has no such step', () => {
    rail(job({ prGate: true, status: 'waiting', phase: 'pr_gate', gate: 'pr_gate' }));
    const items = within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('listitem').map(li => li.getAttribute('aria-label'));
    expect(items.slice(-3)).toEqual(['Push approval: done', 'Push: done', 'PR approval: now']);
    expect(items).toHaveLength(8);
    cleanup();
    rail(job({ prGate: false, status: 'running', phase: 'implementation', gate: null }));
    expect(within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('listitem')).toHaveLength(7);
  });

  it('the current step says whose turn it is: a question is yours, an open pull request is with its reviewers (plan 74)', () => {
    const pill = (j: JobState) => { cleanup(); rail(j); return within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('listitem').find(li => li.getAttribute('aria-current') === 'step')!.textContent; };
    expect(pill(job({ status: 'needs_input', phase: 'analysis', gate: null, pendingQuestionId: 'q1' }))).toContain('Analysis · your turn');
    expect(pill(job({ status: 'needs_input', phase: 'analysis', gate: null, pendingQuestionId: 'q1', askedBack: 'm1' }))).toContain('Analysis · working');
    expect(pill(job({ status: 'paused', phase: 'implementation', gate: null }))).toContain('Implementation · paused');
    expect(pill(job({ phase: 'pr_gate', gate: 'pr_gate', prUrl: 'https://x/pr/1', prState: 'open' }))).toContain('PR approval · in review');
  });

  it('a finished step runs the job again from itself, keeping the changes unless asked', async () => {
    const send = rail(pushGate());
    fireEvent.click(screen.getByRole('button', { name: 'Implementation' }));
    const card = await screen.findByRole('dialog', { name: 'Run again' });
    expect(card.textContent).toContain('Implementation · done');
    fireEvent.click(within(card).getByRole('button', { name: 'Run again from Implementation' }));
    expect(send).toHaveBeenCalledWith({ type: 'rewind', toPhase: 'implementation', worktree: 'keep' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Verification' }));
    const again = await screen.findByRole('dialog', { name: 'Run again' });
    fireEvent.click(within(again).getByRole('radio', { name: 'Start from the base commit' }));
    fireEvent.click(within(again).getByRole('button', { name: 'Run again from Verification' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'rewind', toPhase: 'verification', worktree: 'reset' });
  });

  it('an approval step runs again from the agent step before it', async () => {
    const send = rail(pushGate());
    fireEvent.click(screen.getByRole('button', { name: 'Plan approval' }));
    const card = await screen.findByRole('dialog', { name: 'Run again' });
    expect(card.textContent).toContain('Plan approval · done');
    fireEvent.click(within(card).getByRole('button', { name: 'Run again from Analysis' }));
    expect(send).toHaveBeenCalledWith({ type: 'rewind', toPhase: 'analysis', worktree: 'keep' });
  });

  it('only finished steps are buttons, and none where rewind is not allowed', () => {
    rail(pushGate());
    const buttons = within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('button').map(b => b.getAttribute('aria-label'));
    expect(buttons).toEqual(['Analysis', 'Plan approval', 'Implementation', 'Verification', 'Review']);
    expect(within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('listitem').map(li => li.getAttribute('aria-label')).at(-3)).toBe('Push approval: now');
    cleanup();
    rail(pushGate(), ['cancel']);
    expect(within(screen.getByRole('list', { name: 'Phases' })).queryAllByRole('button')).toEqual([]);
  });

  it('the stages read as one line: finished ones ticked, the current one a pill that says what it needs (board 41)', () => {
    rail(pushGate());
    const list = screen.getByRole('list', { name: 'Phases' });
    expect(within(list).getByRole('button', { name: 'Review' }).textContent).toContain('✓');
    const current = within(list).getByText(/Push approval/);
    expect(current.textContent).toContain('your turn');
    expect(current.className).toContain('rounded-full');
    expect(within(list).getByText('PR approval').textContent).not.toContain('✓');
    cleanup();
    rail(job({ status: 'running', phase: 'implementation', gate: null }));
    expect(within(screen.getByRole('list', { name: 'Phases' })).getByText(/Implementation/).textContent).toContain('working');
    cleanup();
    rail(job({ status: 'needs_input', phase: 'verification', gate: null }));
    expect(within(screen.getByRole('list', { name: 'Phases' })).getByText(/Verification/).textContent).toContain('stopped');
  });

  it('where the line does not fit, the finished stages fold to a count', () => {
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(900);
    const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500);
    try {
      rail(pushGate());
      const list = screen.getByRole('list', { name: 'Phases' });
      expect(list.textContent).toContain('5 done');
      expect(within(list).queryAllByRole('button')).toEqual([]);
      expect(within(list).getByText(/Push approval/).textContent).toContain('your turn');
      cleanup();
      rail(job({ status: 'done', phase: 'pr_gate', gate: null }));
      expect(screen.getByRole('list', { name: 'Phases' }).textContent).toBe('✓All 8 stages done');
    } finally {
      scroll.mockRestore();
      client.mockRestore();
    }
  });
});

describe('the job page title (plan 74)', () => {
  it('shows the title, then the key with the tickets it also covers, the project and the model', () => {
    titleLine({ job: job({ alsoCovers: ['DEMO-4480', 'DEMO-4481'] }) });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('[Admin Portal] Export: include every grid column');
    expect(screen.getByText('DEMO-4474')).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
    expect(screen.getByText(/Partner portal · Opus 5\.6/)).toBeTruthy();
  });

  it('⋯ holds the details: live, branch, size and the pull request', async () => {
    titleLine({ job: job({ prUrl: 'https://example.test/pr/9' }) });
    expect(screen.queryByText('runner/demo-4474-05791606')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Job details and actions' }));
    const details = await screen.findByRole('dialog', { name: 'Job details and actions' });
    expect(within(details).getByText('Live')).toBeTruthy();
    expect(within(details).getByText('runner/demo-4474-05791606')).toBeTruthy();
    expect(within(details).getByText(/4 files/)).toBeTruthy();
    expect(within(details).getByRole('link', { name: /Pull request/ }).getAttribute('href')).toBe('https://example.test/pr/9');
  });

  it('⋯ offers only the rare actions the job allows, and Focus, which leaves a button to come back', async () => {
    const p = titleLine({ allowed: ['decideGate', 'attach'] });
    fireEvent.click(screen.getByRole('button', { name: 'Job details and actions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Attach terminal' }));
    expect(p.send).toHaveBeenCalledWith({ type: 'attach' });
    fireEvent.click(screen.getByRole('button', { name: 'Job details and actions' }));
    expect(screen.queryByRole('button', { name: 'Cancel job' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show the job list and panel' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Focus on the chat' }));
    expect(p.onFocus).toHaveBeenCalledWith(true);
    cleanup();
    const q = titleLine({ focus: true });
    fireEvent.click(screen.getByRole('button', { name: 'Show the job list and panel' }));
    expect(q.onFocus).toHaveBeenCalledWith(false);
  });

  it('Rewind stays in sight beside ⋯ and sends the step picked (board 40)', async () => {
    const p = titleLine();
    fireEvent.click(screen.getByRole('button', { name: 'Rewind' }));
    const form = await screen.findByRole('dialog', { name: 'Rewind' });
    fireEvent.change(within(form).getByLabelText('Rewind to'), { target: { value: 'implementation' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Rewind job' }));
    expect(p.send).toHaveBeenCalledWith({ type: 'rewind', toPhase: 'implementation', worktree: 'keep' });
    cleanup();
    titleLine({ allowed: ['attach', 'cancel'] });
    expect(screen.queryByRole('button', { name: 'Rewind' })).toBeNull();
  });
});

describe('the card with the next step (plan 74)', () => {
  const turn = () => within(screen.getByRole('region', { name: /^Your turn/ }));

  it('at the plan approval: read it, approve it, add a ticket, and reject behind ⋯', async () => {
    const { send, onOpen } = card(job(), ['decideGate', 'addTicket']);
    expect(turn().getByText('Your turn: read the plan and approve it')).toBeTruthy();
    expect(turn().getByText('Plan revision 2')).toBeTruthy();
    expect(await turn().findByText('Add a ticket')).toBeTruthy();
    fireEvent.click(turn().getByRole('button', { name: 'Read the plan' }));
    expect(onOpen).toHaveBeenCalledWith('plan');
    fireEvent.click(turn().getByRole('button', { name: 'Approve plan' }));
    expect(send).toHaveBeenCalledWith({ type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@2', note: '' });
    expect(turn().getByRole('button', { name: 'More decisions' })).toBeTruthy();
    cleanup();
    card(job({ planReadiness: 'needs_decision' }), ['decideGate']);
    expect(turn().getByText('Your turn: the plan has a question for you')).toBeTruthy();
  });

  it('no card while the agent replies at the plan approval; the strip says the plan may change', () => {
    expect(card(job({ replying: true }), ['message']).container.textContent).toBe('');
    strip(job({ replying: true }), ['message']);
    expect(screen.getByRole('status', { name: 'What the job is doing' }).textContent).toContain('may revise the plan');
  });

  it('at the push: see the changes, approve the push', () => {
    const { send, onOpen } = card(job({ phase: 'push_gate', gate: 'push_gate' }), ['decideGate'], { gateSubject: 'commit@abc' });
    expect(turn().getByText('Your turn: the change is ready to push')).toBeTruthy();
    fireEvent.click(turn().getByRole('button', { name: 'See the changes' }));
    expect(onOpen).toHaveBeenCalledWith('changes');
    fireEvent.click(turn().getByRole('button', { name: 'Approve push' }));
    expect(send).toHaveBeenCalledWith({ type: 'decideGate', gate: 'push_gate', decision: 'approve', subject: 'commit@abc', note: '' });
  });

  it('after the push: Mark complete and the pull request, with Cancel job behind ⋯', () => {
    card(job({ gate: 'pr_gate', phase: 'pr_gate', prUrl: 'https://example.test/pr/9', prState: 'open' }), ['decideGate', 'cancel'], { gateSubject: 'pr_gate@1' });
    const s = within(screen.getByRole('region', { name: 'Pull request open · with its reviewers' }));
    expect(s.getByRole('button', { name: 'Mark complete' })).toBeTruthy();
    expect(s.getByRole('link', { name: /Open pull request/ })).toBeTruthy();
    expect(s.getByRole('button', { name: 'More decisions' })).toBeTruthy();
  });

  it('a job that could not start says why, with the way to fix it first and Retry beside it', () => {
    const { send } = card(job({ status: 'needs_input', gate: null, phase: 'analysis', reason: 'preflight_failed', reasonDetail: 'unauthorized: git could not sign in' }), ['retry']);
    const s = within(screen.getByRole('region', { name: 'Could not start' }));
    expect(s.getByRole('alert').textContent).toBe('Git could not sign in. Save a working token in Settings, under Code host, then press Retry.');
    expect(s.getByRole('link', { name: 'Fix sign-in' }).getAttribute('href')).toBe('#/settings/code-host');
    fireEvent.click(s.getByRole('button', { name: 'Retry' }));
    expect(send).toHaveBeenCalledWith({ type: 'retry' });
  });

  it('a stop with no detail says its reason; a question, a check in Chrome and a working job have no card here', () => {
    card(job({ status: 'needs_input', gate: null, phase: 'verification', reason: 'repeated_failure', reasonDetail: null }), ['retry']);
    expect(within(screen.getByRole('region', { name: 'Stopped at Verification' })).getByRole('alert').textContent).toBe('Repeated failure.');
    cleanup();
    for (const quiet of [
      { status: 'needs_input', gate: null, pendingQuestionId: 'q1' },
      { status: 'needs_input', gate: null, phase: 'ui_check', reason: 'ui_check_by_operator' },
      { status: 'running', gate: null, phase: 'implementation' },
    ]) expect(card(job(quiet as Partial<JobState>), ['retry']).container.textContent).toBe('');
  });
});

describe('the strip on the message box (plan 65)', () => {
  it('running: what it does now, and Pause; paused: Resume', () => {
    const run = strip(job({ status: 'running', phase: 'implementation', gate: null }), ['pause'], { status: 'Working · Implementation · Edit src/export.ts' });
    expect(screen.getByRole('status', { name: 'What the job is doing' }).textContent).toContain('Edit src/export.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(run.send).toHaveBeenCalledWith({ type: 'pause' });
    cleanup();
    const paused = strip(job({ status: 'paused', gate: null }), ['resume'], { status: 'Paused' });
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(paused.send).toHaveBeenCalledWith({ type: 'resume' });
  });

  it('while a question waits the answer is the one bright button, and Retry is a quiet way out', () => {
    strip(job({ status: 'needs_input', gate: null, pendingQuestionId: 'q1' }), ['answer', 'retry'], { status: 'Waiting for your answer' });
    expect(screen.getByRole('button', { name: 'Retry' }).className).not.toContain('bg-brand');
    cleanup();
    strip(job({ status: 'needs_input', gate: null, pendingQuestionId: 'q1', askedBack: 'm1' }), ['retry'], { status: 'The agent is replying to you' });
    expect(screen.getByRole('button', { name: 'Retry' }).className).not.toContain('bg-brand');
    expect(screen.getByRole('status', { name: 'What the job is doing' }).className).toContain('bg-blue-50');
  });

  it('says nothing twice: an approval and a stop are on the card', () => {
    strip(job(), ['decideGate'], { status: 'Waiting for you' });
    strip(job({ status: 'needs_input', gate: null, reason: 'phase_failed' }), ['retry'], { status: 'Stopped' });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a terminal attached: who has it, and Detach', () => {
    const { send } = strip(job({ status: 'running', gate: null, terminal: { by: 'alice', purpose: 'session' } as JobState['terminal'] }), ['detach']);
    expect(screen.getByRole('status', { name: 'What the job is doing' }).textContent).toContain('alice');
    fireEvent.click(screen.getByRole('button', { name: 'Detach terminal' }));
    expect(send).toHaveBeenCalledWith({ type: 'detach' });
  });

  it('done: the outcome, the working copy, and the pull request', () => {
    strip(job({ status: 'done', gate: null, prUrl: 'https://example.test/pr/9' }), ['message'], { workingCopy: 'removed' });
    const s = screen.getByRole('status', { name: 'What the job is doing' });
    expect(s.textContent).toContain('Done · working copy removed');
    expect(within(s).getByRole('link', { name: /Pull request/ }).getAttribute('href')).toBe('https://example.test/pr/9');
  });
});

describe('the message box with the strip (plan 65)', () => {
  it('carries the strip at its top edge, drops the status line, and keeps its help behind ⓘ', async () => {
    render(<Composer canSend onSend={vi.fn(async () => {})} onContinue={vi.fn(async () => {})} fixed={false} pills={[]}
      strip={<div role="status" aria-label="What the job is doing">Pull request open</div>} />);
    const form = screen.getByRole('textbox', { name: 'Message the agent' }).closest('form')!;
    expect(within(form).getByRole('status', { name: 'What the job is doing' })).toBeTruthy();
    expect(within(form).queryByText(/messages reach the agent/)).toBeNull();
    expect(within(form).queryByText(/your text is the brief/)).toBeNull();
    expect(within(form).getByRole('button', { name: 'How sending works' })).toBeTruthy();
  });
});

describe('Focus folds the job list (plan 65)', () => {
  it('the job list shows its rail while folded is asked for, whatever it was', async () => {
    render(<JobSidebar jobs={[]} cards={{}} folded />);
    expect(screen.getByRole('button', { name: 'Show job list' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
  });
});
