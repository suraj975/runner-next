// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { ChangesView, locateComment, parsePatch, type ChangeSet, type CommentsProps } from './ChangesView';
import type { OperatorComment } from '../lib/api';

afterEach(cleanup);

const patch = '@@ -1,3 +1,4 @@\n one\n-two\n+TWO\n+three\n four\n';
const HEAD = 'bbbbbbbbbbbb';
const changes: ChangeSet = {
  base: 'aaaaaaaaaaaa', head: HEAD, additions: 2, deletions: 1, truncated: false,
  files: [{ path: 'src/a.tsx', status: 'modified', additions: 2, deletions: 1, binary: false, patch, truncated: false }],
};

const comment = (over: Partial<OperatorComment>): OperatorComment => ({
  id: 'c1', jobId: 'j', file: 'src/a.tsx', startLine: 2, endLine: 2, commit: HEAD, quote: 'TWO', body: 'Rename TWO', status: 'draft',
  batchId: null, answer: null, createdBy: 'alice', createdAt: 't', updatedBy: 'alice', updatedAt: 't', ...over,
});

function setup(list: OperatorComment[] = [], canSend = true) {
  const props: CommentsProps = {
    list, canSend,
    onSave: vi.fn(async () => {}), onEdit: vi.fn(async () => {}), onDelete: vi.fn(async () => {}), onSend: vi.fn(async () => {}),
  };
  render(<ChangesView changes={changes} currentHead={HEAD} comments={props} />);
  return props;
}

const lineButton = (n: number) => screen.getByRole('button', { name: `Comment on line ${n}` });

describe('comments on the Changes tab', () => {
  it('clicking a line number opens a box under the line, and Save makes a draft of that line on this commit', async () => {
    const p = setup();
    fireEvent.mouseDown(lineButton(2));
    fireEvent.mouseUp(lineButton(2));
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), { target: { value: 'Rename TWO' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(p.onSave).toHaveBeenCalledWith({ file: 'src/a.tsx', startLine: 2, endLine: 2, commit: HEAD, quote: 'TWO', body: 'Rename TWO' });
  });

  it('shift-click or a drag selects a range of lines, quoting each', () => {
    const p = setup();
    fireEvent.mouseDown(lineButton(2));
    fireEvent.mouseUp(lineButton(2));
    fireEvent.mouseDown(lineButton(3), { shiftKey: true });
    fireEvent.mouseUp(lineButton(3));
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), { target: { value: 'Both' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(p.onSave).toHaveBeenCalledWith(expect.objectContaining({ startLine: 2, endLine: 3, quote: 'TWO\nthree' }));
    cleanup();
    const q = setup();
    fireEvent.mouseDown(lineButton(1));
    fireEvent.mouseEnter(lineButton(3));
    fireEvent.mouseUp(lineButton(3));
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), { target: { value: 'All three' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(q.onSave).toHaveBeenCalledWith(expect.objectContaining({ startLine: 1, endLine: 3, quote: 'one\nTWO\nthree' }));
  });

  it('drafts show inline with a DRAFT tag, Edit and Delete, a count in the file list, and a bar to send them', () => {
    const p = setup([comment({}), comment({ id: 'c2', startLine: 4, endLine: 4, quote: 'four', body: 'And four' })]);
    expect(screen.getAllByText('DRAFT')).toHaveLength(2);
    expect(screen.getByText('2 drafts')).toBeTruthy();
    expect(screen.getByText('2 comments not sent')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]!);
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), { target: { value: 'Rename it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(p.onEdit).toHaveBeenCalledWith('c1', 'Rename it');
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' }).at(-1)!);
    expect(p.onDelete).toHaveBeenCalledWith('c2');
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 comments to Fix' }));
    expect(p.onSend).toHaveBeenCalledWith(['c1', 'c2'], '');
  });

  it('Show all lists every draft with its place and code, and takes an extra note for the agent', () => {
    const p = setup([comment({}), comment({ id: 'c2', startLine: 4, endLine: 4, quote: 'four', body: 'And four' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    const list = screen.getByRole('list', { name: 'Comments not sent' });
    expect(within(list).getByText('src/a.tsx:2')).toBeTruthy();
    expect(within(list).getByText('src/a.tsx:4')).toBeTruthy();
    expect(within(list).getByText('And four')).toBeTruthy();
    expect(within(list).getAllByRole('button', { name: 'Go to line' })).toHaveLength(2);
    fireEvent.change(screen.getByRole('textbox', { name: 'Note for the agent (optional)' }), { target: { value: 'keep it small' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 comments to Fix' }));
    expect(p.onSend).toHaveBeenCalledWith(['c1', 'c2'], 'keep it small');
  });

  it('outside the push approval the drafts wait, with a hint', () => {
    setup([comment({})], false);
    expect((screen.getByRole('button', { name: 'Send 1 comment to Fix' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Send is available at the push approval')).toBeTruthy();
  });

  it('answered comments fold away under "Show N resolved", each with its answer', () => {
    setup([
      comment({ status: 'answered', answer: { outcome: 'addressed', note: 'renamed', commit: 'def4567890' } }),
      comment({ id: 'c2', startLine: 4, endLine: 4, quote: 'four', body: 'And four', status: 'answered', answer: { outcome: 'not_changed', note: 'needed', commit: null } }),
    ]);
    expect(screen.queryByText(/Addressed in/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 resolved' }));
    expect(screen.getByText('Addressed in def4567: renamed')).toBeTruthy();
    expect(screen.getByText('Not changed: needed')).toBeTruthy();
  });

  it('a comment from an earlier commit follows its code, or says the line changed', () => {
    const lines = parsePatch(patch);
    expect(locateComment(comment({ commit: 'old', startLine: 9, endLine: 9, quote: 'three' }), lines, HEAD)).toEqual({ line: 3, changed: false });
    expect(locateComment(comment({ commit: 'old', quote: 'gone' }), lines, HEAD)).toEqual({ line: null, changed: true });
    expect(locateComment(comment({ quote: 'whatever' }), lines, HEAD)).toEqual({ line: 2, changed: false });
    setup([comment({ commit: 'oldoldold999', quote: 'gone', status: 'sent', batchId: 'b' })]);
    expect(screen.getByText('line changed since oldoldo')).toBeTruthy();
  });
});
