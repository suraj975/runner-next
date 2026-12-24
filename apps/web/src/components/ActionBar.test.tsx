// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { ActionName } from '@runner-next/core';
const ticketTools = vi.fn(async () => ({ tools: [{ id: 'jira', connected: true }], nextName: 'TASK-1' }));
vi.mock('../lib/api', () => ({ api: { ticketTools: () => ticketTools() } }));
const { ActionBar } = await import('./ActionBar');

afterEach(cleanup);
// Radix positions popovers with ResizeObserver, which jsdom does not have.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const phases = ['analysis', 'implementation', 'verification', 'review', 'push'];

function setup(allowed: ActionName[], gate: string | null = null, gateSubject: string | null = null) {
  const send = vi.fn(async () => {});
  render(<ActionBar allowed={allowed} gate={gate} gateSubject={gateSubject} phases={phases} send={send} />);
  return send;
}

const buttonNames = () => screen.queryAllByRole('button').map(b => b.textContent);

describe('ActionBar', () => {
  it('Retry is the bright button, except while a question waits for its answer', () => {
    setup(['retry']);
    expect(screen.getByRole('button', { name: 'Retry' }).className).toContain('bg-brand');
    cleanup();
    setup(['answer', 'retry']);
    expect(screen.getByRole('button', { name: 'Retry' }).className).not.toContain('bg-brand');
  });

  it('attach and detach send their commands', () => {
    const send = setup(['attach']);
    fireEvent.click(screen.getByRole('button', { name: 'Attach terminal' }));
    expect(send).toHaveBeenCalledWith({ type: 'attach' });
    cleanup();
    const send2 = setup(['detach']);
    fireEvent.click(screen.getByRole('button', { name: 'Detach terminal' }));
    expect(send2).toHaveBeenCalledWith({ type: 'detach' });
  });

  it('renders only the actions the server allows', () => {
    setup(['message', 'pause', 'configure', 'cancel', 'rewind']);
    expect(buttonNames()).toEqual(['Pause', 'Rewind', 'Cancel']);
    cleanup();
    setup(['message', 'resume', 'cancel']);
    expect(buttonNames()).toEqual(['Resume', 'Cancel']);
    cleanup();
    setup([]);
    expect(buttonNames()).toEqual([]);
  });

  it('while the agent replies at plan approval, says why there is no Approve', () => {
    render(<ActionBar allowed={['message', 'cancel']} gate="plan" gateSubject="plan@2" replying phases={[]} send={async () => {}} />);
    expect(screen.getByRole('status').textContent).toContain('The agent is replying and may revise the plan');
    expect(screen.queryByRole('button', { name: 'Approve plan' })).toBeNull();
  });

  it('approve sends decideGate with the server gate subject; there is no note box and no Reject beside it', () => {
    const send = setup(['decideGate', 'message', 'cancel', 'rewind'], 'plan', 'plan@2');
    expect(buttonNames()).toEqual(['Approve plan', '⋯', 'Rewind', 'Cancel']);
    expect(screen.queryByPlaceholderText('note (optional)')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Want changes? Tell the agent in the chat');
    fireEvent.click(screen.getByRole('button', { name: 'Approve plan' }));
    expect(send).toHaveBeenCalledWith({ type: 'decideGate', gate: 'plan', decision: 'approve', subject: 'plan@2', note: '' });
  });

  it('at the PR approval the bar leaves the decision and Cancel to the PR approval banner', () => {
    setup(['decideGate', 'continueJob', 'message', 'cancel', 'rewind', 'attach'], 'pr_gate', 'commit@abc');
    expect(screen.queryByRole('status')).toBeNull();
    expect(buttonNames()).toEqual(['Attach terminal', 'Rewind']);
  });

  it('at the push approval, the hint points to Send back to fix', () => {
    setup(['decideGate', 'sendBackToFix'], 'push_gate', 'commit@abc');
    expect(screen.getByRole('status').textContent).toContain('Send back to fix in the chat');
  });

  it('reject sits under the more menu and asks to confirm before stopping the job', async () => {
    const send = setup(['decideGate'], 'push_gate', 'commit@abc');
    fireEvent.click(screen.getByRole('button', { name: 'More decisions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reject and stop the job' }));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, reject' }));
    expect(send).toHaveBeenCalledWith({ type: 'decideGate', gate: 'push_gate', decision: 'reject', subject: 'commit@abc', note: '' });
  });

  it('rewind sends the chosen phase and worktree mode', () => {
    const send = setup(['rewind']);
    fireEvent.click(screen.getByRole('button', { name: 'Rewind' }));
    fireEvent.change(screen.getByLabelText('Rewind to'), { target: { value: 'implementation' } });
    fireEvent.change(screen.getByLabelText('Worktree'), { target: { value: 'reset' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rewind job' }));
    expect(send).toHaveBeenCalledWith({ type: 'rewind', toPhase: 'implementation', worktree: 'reset' });
  });

  it('retry, pause and a confirmed cancel send their commands', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const send = setup(['retry', 'pause', 'cancel']);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(send.mock.calls.map(c => (c as unknown as [{ type: string }])[0].type)).toEqual(['retry', 'pause', 'cancel']);
  });
});

describe('ActionBar on a phone', () => {
  it('shows only the actions it is given', () => {
    render(<ActionBar allowed={['pause', 'attach', 'rewind', 'cancel']} gate={null} gateSubject={null} phases={['analysis']} send={async () => {}} only={['pause']} />);
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Pause']);
  });

  it('with no ticket tool connected there is nothing to add a ticket from', async () => {
    ticketTools.mockResolvedValueOnce({ tools: [{ id: 'jira', connected: false }], nextName: 'TASK-1' });
    render(<ActionBar allowed={['decideGate', 'addTicket']} gate="plan" gateSubject="plan@1" phases={phases} send={async () => {}} addTicket={async () => {}} />);
    await vi.waitFor(() => expect(ticketTools).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 0));
    expect(screen.queryByRole('button', { name: 'Add a ticket' })).toBeNull();
  });

  it('at the plan approval a ticket can be added; it goes to addTicket, not the command route (plan 64)', async () => {
    const send = vi.fn(async () => {});
    const addTicket = vi.fn(async (_key: string) => {});
    render(<ActionBar allowed={['decideGate', 'addTicket']} gate="plan" gateSubject="plan@1" phases={phases} send={send} addTicket={addTicket} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a ticket' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Ticket link or key' }), { target: { value: 'abc-8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to the plan' }));
    await vi.waitFor(() => expect(addTicket).toHaveBeenCalledWith('abc-8'));
    expect(send).not.toHaveBeenCalled();
    cleanup();
    render(<ActionBar allowed={['decideGate']} gate="plan" gateSubject="plan@1" phases={phases} send={send} addTicket={addTicket} />);
    expect(screen.queryByRole('button', { name: 'Add a ticket' })).toBeNull();
  });
});
