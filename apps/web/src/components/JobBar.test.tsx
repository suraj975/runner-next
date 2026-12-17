// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { ActionName, JobState } from '@runner-next/core';
import { DecisionStrip, JobTitleLine, StepRail } from './JobBar';
import { Composer } from './Composer';
import { JobSidebar } from './JobSidebar';

afterEach(cleanup);
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const job = (over: Partial<JobState> = {}) => ({
  id: 'j1', ticketKey: 'DEMO-4474', alsoCovers: [], repoId: 'admin', templateId: 'standard', prGate: true, status: 'waiting', phase: 'plan', gate: 'plan',
  lastFailureFingerprint: {}, branch: 'runner/demo-4474-05791606', prUrl: null, prState: null, prClosed: null, planRevision: 2, replying: false, terminal: null,
  config: { autoApprovePlan: false, autoPush: false }, ...over,
}) as unknown as JobState;

const titleLine = (over: Partial<Parameters<typeof JobTitleLine>[0]> = {}) => {
  const props = {
    job: job(), title: '[Admin Portal] Export: include every grid column', links: null, connected: true, diff: { files: 4, additions: 105, deletions: 10 },
    worktree: null, worktreeRemovedAt: null, editor: 'vscode' as const, onEditor: vi.fn(), allowed: ['decideGate', 'attach', 'rewind', 'cancel'] as ActionName[],
    phases: ['analysis', 'implementation'], send: vi.fn(async () => {}), focus: false, onFocus: vi.fn(), ...over,
  };
  render(<JobTitleLine {...props} />);
  return props;
};

const strip = (j: JobState, allowed: ActionName[], over: Record<string, unknown> = {}) => {
  const send = vi.fn(async () => {});
  const addTicket = vi.fn(async () => {});
  render(<DecisionStrip job={j} allowed={allowed} gateSubject="plan@2" summary={[{ ok: null, text: 'Plan revision 2' }]} status="" send={send} addTicket={addTicket} workingCopy="kept" {...over} />);
  return { send, addTicket };
};

describe('the job page title line (plan 65)', () => {
  it('the step rail names every step and its state', () => {
    render(<StepRail job={job({ status: 'running', phase: 'implementation', gate: null, lastFailureFingerprint: { verification: 'f' } })} />);
    const items = within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('listitem').map(li => li.getAttribute('aria-label'));
    expect(items.slice(0, 4)).toEqual(['Analysis: done', 'Plan approval: done', 'Implementation: now', 'Verification: failed last time']);
    expect(items.at(-1)).toBe('PR approval: to do');
  });

  it('a job with the PR approval shows it as the last step, current after the push; a job from before has no such step', () => {
    render(<StepRail job={job({ prGate: true, status: 'waiting', phase: 'pr_gate', gate: 'pr_gate' })} />);
    const items = within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('listitem').map(li => li.getAttribute('aria-label'));
    expect(items.slice(-3)).toEqual(['Push approval: done', 'Push: done', 'PR approval: now']);
    expect(items).toHaveLength(8);
    cleanup();
    render(<StepRail job={job({ prGate: false, status: 'running', phase: 'implementation', gate: null })} />);
    expect(within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('listitem')).toHaveLength(7);
  });

  it('shows the title, the key with the tickets it also covers, and the current step with its number', () => {
    titleLine({ job: job({ alsoCovers: ['DEMO-4480', 'DEMO-4481'] }) });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('[Admin Portal] Export: include every grid column');
    expect(screen.getByText('DEMO-4474')).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
    expect(screen.getByText(/Plan approval · 2 of \d/)).toBeTruthy();
  });

  it('Details holds the links line: live, branch, size and the pull request', async () => {
    titleLine({ job: job({ prUrl: 'https://example.test/pr/9' }) });
    expect(screen.queryByText('runner/demo-4474-05791606')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    const details = await screen.findByRole('dialog', { name: 'Job details' });
    expect(within(details).getByText('Live')).toBeTruthy();
    expect(within(details).getByText('runner/demo-4474-05791606')).toBeTruthy();
    expect(within(details).getByText(/4 files/)).toBeTruthy();
    expect(within(details).getByRole('link', { name: /Pull request/ }).getAttribute('href')).toBe('https://example.test/pr/9');
  });

  it('⋯ offers only the rare actions the job allows, and Focus toggles', async () => {
    const p = titleLine({ allowed: ['decideGate', 'attach', 'cancel'] });
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Attach terminal' }));
    expect(p.send).toHaveBeenCalledWith({ type: 'attach' });
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('button', { name: 'Rewind' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Cancel job' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Focus on the chat' }));
    expect(p.onFocus).toHaveBeenCalledWith(true);
    cleanup();
    titleLine({ focus: true });
    expect(screen.getByRole('button', { name: 'Show the job list and panel' })).toBeTruthy();
  });
});

describe('the decision strip on the message box (plan 65)', () => {
  it('at the plan approval: the ask, Add a ticket, Approve plan, and reject behind ⋯', async () => {
    const { send } = strip(job(), ['decideGate', 'addTicket']);
    const s = screen.getByRole('status', { name: 'What the job needs' });
    expect(s.textContent).toContain('Plan ready');
    expect(s.textContent).toContain('Plan revision 2');
    expect(within(s).getByText('Add a ticket')).toBeTruthy();
    fireEvent.click(within(s).getByRole('button', { name: 'Approve plan' }));
    expect(send).toHaveBeenCalledWith({ type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@2', note: '' });
    expect(within(s).getByRole('button', { name: 'More decisions' })).toBeTruthy();
  });

  it('while the agent replies at the plan approval it says the plan may change, with no approve', () => {
    strip(job({ replying: true }), ['message']);
    const s = screen.getByRole('status', { name: 'What the job needs' });
    expect(s.textContent).toContain('may revise the plan');
    expect(within(s).queryByRole('button', { name: 'Approve plan' })).toBeNull();
  });

  it('running: what it does now, and Pause; paused: Resume; stopped: Retry', () => {
    const run = strip(job({ status: 'running', phase: 'implementation', gate: null }), ['pause'], { status: 'Working · Implementation · Edit src/export.ts' });
    expect(screen.getByRole('status', { name: 'What the job needs' }).textContent).toContain('Edit src/export.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(run.send).toHaveBeenCalledWith({ type: 'pause' });
    cleanup();
    const paused = strip(job({ status: 'paused', gate: null }), ['resume'], { status: 'Paused' });
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(paused.send).toHaveBeenCalledWith({ type: 'resume' });
    cleanup();
    const stopped = strip(job({ status: 'needs_input', gate: null }), ['retry'], { status: 'Stopped: needs your input' });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(stopped.send).toHaveBeenCalledWith({ type: 'retry' });
  });

  it('a terminal attached: who has it, and Detach', () => {
    const { send } = strip(job({ status: 'running', gate: null, terminal: { by: 'alice', purpose: 'session' } as JobState['terminal'] }), ['detach']);
    expect(screen.getByRole('status', { name: 'What the job needs' }).textContent).toContain('alice');
    fireEvent.click(screen.getByRole('button', { name: 'Detach terminal' }));
    expect(send).toHaveBeenCalledWith({ type: 'detach' });
  });

  it('done: the outcome, the working copy, and the pull request', () => {
    strip(job({ status: 'done', gate: null, prUrl: 'https://example.test/pr/9' }), ['message'], { workingCopy: 'removed' });
    const s = screen.getByRole('status', { name: 'What the job needs' });
    expect(s.textContent).toContain('Done · working copy removed');
    expect(within(s).getByRole('link', { name: /Pull request/ }).getAttribute('href')).toBe('https://example.test/pr/9');
  });

  it('at the PR approval: Mark complete, and Cancel job behind ⋯', () => {
    strip(job({ status: 'waiting', gate: 'pr_gate', phase: 'pr_gate', prUrl: 'https://example.test/pr/9', prState: 'open' }), ['decideGate', 'cancel'], { gateSubject: 'pr_gate@1' });
    const s = screen.getByRole('status', { name: 'What the job needs' });
    expect(within(s).getByRole('button', { name: 'Mark complete' })).toBeTruthy();
    expect(within(s).getByRole('link', { name: /Open pull request/ })).toBeTruthy();
  });
});

describe('the message box with the strip (plan 65)', () => {
  it('carries the strip at its top edge, drops the status line, and keeps its help behind ⓘ', async () => {
    render(<Composer canSend onSend={vi.fn(async () => {})} onContinue={vi.fn(async () => {})} fixed={false} pills={[]}
      strip={<div role="status" aria-label="What the job needs">Pull request open</div>} />);
    const form = screen.getByRole('textbox', { name: 'Message the agent' }).closest('form')!;
    expect(within(form).getByRole('status', { name: 'What the job needs' })).toBeTruthy();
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
