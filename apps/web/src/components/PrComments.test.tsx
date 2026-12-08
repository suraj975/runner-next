// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import type { JobState, PrComment, PrCommentRound } from '@runner-next/core';
import { PrComments } from './PrComments';

afterEach(cleanup);

const PR = 'https://github.com/acme/api/pull/7';
const thread = (id: string, o: Partial<PrComment> = {}): PrComment => ({
  id, author: 'Rania', body: `Comment ${id}`, replies: [], resolved: false, createdAt: '2026-01-01T00:00:00Z', ...o,
});
const job = (over: Partial<JobState> = {}) => ({
  status: 'waiting', gate: 'pr_gate', phase: 'pr_gate', prUrl: PR, prState: 'open', prCommentsReadAt: '2026-01-01T11:05:00Z', prCommentsReadPending: false,
  prComments: [thread('r1', { file: 'src/a.ts', line: 4, replies: [{ author: 'Omar', body: '+1' }] }), thread('i2', { author: 'Omar', body: 'Add a test' }), thread('r3', { resolved: true, body: 'Old one', file: 'src/old.ts' })],
  prCommentRounds: [], ...over,
}) as JobState;

function setup(over: Partial<JobState> = {}, can = { send: true, read: true }) {
  const onSend = vi.fn(async (_a: { ids: string[]; note: string; reply: boolean }) => {});
  const onRead = vi.fn(async () => {});
  render(<PrComments job={job(over)} canSend={can.send} canRead={can.read} onSend={onSend} onRead={onRead} />);
  return { onSend, onRead };
}

describe('PrComments', () => {
  it('lists the open comments with author and place, folds the resolved ones, and reads now on request', () => {
    const { onRead } = setup();
    expect(screen.getByRole('heading', { name: 'Review comments' })).toBeTruthy();
    expect(screen.getByText('2 open')).toBeTruthy();
    expect(screen.getByText('src/a.ts:4')).toBeTruthy();
    expect(screen.getByText('On the pull request')).toBeTruthy();
    expect(screen.getByText('1 reply')).toBeTruthy();
    expect(screen.getByText('1 resolved on the pull request')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Read now' }));
    expect(onRead).toHaveBeenCalled();
  });

  it('ticking comments offers Send N to Fix with a note and the reply switch, on by default', async () => {
    const { onSend } = setup();
    expect(screen.queryByRole('button', { name: /to Fix/ })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Send Rania\'s comment to Fix' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Send Omar\'s comment to Fix' }));
    expect((screen.getByRole('checkbox', { name: 'Reply on the pull request when pushed' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText(/Add a note for the agent/), { target: { value: 'Only these two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 to Fix' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith({ ids: ['r1', 'i2'], note: 'Only these two', reply: true }));
  });

  it('the reply switch can be turned off', async () => {
    const { onSend } = setup();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Send Rania\'s comment to Fix' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Reply on the pull request when pushed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send 1 to Fix' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith({ ids: ['r1'], note: '', reply: false }));
  });

  it('without the actions it only lists: no boxes, no Read now', () => {
    setup({}, { send: false, read: false });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Read now' })).toBeNull();
  });

  it('a comment sent in a round shows the agent\'s answer and whether the reply went out, and is no longer offered', () => {
    const round: PrCommentRound = {
      round: 2, comments: [thread('r1', { file: 'src/a.ts', line: 4 }), thread('i2', { author: 'Omar', body: 'Add a test' })], reply: true,
      answers: [{ id: 'r1', outcome: 'addressed', note: 'Sign first now' }, { id: 'i2', outcome: 'not_changed', note: 'A test exists' }],
      replies: [{ id: 'r1', ok: true }, { id: 'i2', ok: false, detail: 'no_access: GitHub reply failed (403)' }],
    };
    setup({ prCommentRounds: [round] });
    expect(screen.getByText('0 open')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Send Rania\'s comment to Fix' })).toBeNull();
    expect(screen.getByText('Sent to Fix in round 2')).toBeTruthy();
    expect(screen.getByText('Addressed · replied on the pull request')).toBeTruthy();
    expect(screen.getByText('Sign first now')).toBeTruthy();
    expect(screen.getByText('Not changed · reply failed')).toBeTruthy();
    expect(screen.getByText('Reply failed: no_access: GitHub reply failed (403)')).toBeTruthy();
  });

  it('a long comment starts folded to its first lines, without the HTML comments bots add, and opens in full', () => {
    const body = ['<!-- bot-generated:v1 -->', 'Empty ids are dropped.', '', 'Line three', 'Line four', 'Line five', 'Line six', 'Line seven', 'The hidden end'].join('\n');
    setup({ prComments: [thread('r1', { body })] });
    expect(screen.queryByText(/bot-generated/)).toBeNull();
    expect(screen.getByText(/Empty ids are dropped/)).toBeTruthy();
    expect(screen.queryByText(/The hidden end/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByText(/The hidden end/)).toBeTruthy();
  });

  it('a round shows one line per comment, with its outcome, folded until opened', () => {
    setup({ prCommentRounds: [{ round: 2, comments: [thread('r1', { file: 'src/a.ts', line: 4 })], reply: true, answers: [{ id: 'r1', outcome: 'addressed', note: 'Done' }], replies: [{ id: 'r1', ok: true }] }] });
    const row = screen.getByText('Comment r1').closest('details')!;
    expect(row.open).toBe(false);
    const summary = within(row.querySelector('summary')!);
    for (const text of ['Rania', 'src/a.ts:4', 'Addressed · replied on the pull request']) expect(summary.getByText(text)).toBeTruthy();
  });

  it('before the push, a round says when its replies will go', () => {
    setup({ prCommentRounds: [{ round: 2, comments: [thread('r1')], reply: true, answers: [], replies: null }] });
    expect(screen.getByText('Waiting for the agent\'s answer')).toBeTruthy();
    expect(screen.getByText('Replies go on the pull request when this round is pushed')).toBeTruthy();
  });
});
