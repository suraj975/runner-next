// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { QuestionPicker } from './QuestionPicker';

afterEach(cleanup);

const questions = [
  { question: 'Which grid should the table use?', options: ['Shared DataGrid', 'Plain table'], recommended: 'Shared DataGrid', why: 'The page already uses it elsewhere' },
  { question: 'Should Reject need a reason?', options: ['Always', 'Only for refunds over 1,000'] },
];

describe('QuestionPicker', () => {
  it('lists each question\'s options in order, marks the recommended one with its reason, and ends with Other', () => {
    render(<QuestionPicker questions={questions} onSubmit={async () => {}} submitLabel="Send answers" />);
    const first = screen.getByRole('radiogroup', { name: 'Which grid should the table use?' });
    const options = within(first).getAllByRole('radio');
    expect(options.map(o => o.getAttribute('aria-label') ?? o.textContent)).toEqual(['Shared DataGrid', 'Plain table', 'Other']);
    expect(within(first).getByText('Recommended')).toBeTruthy();
    expect(within(first).getByText('The page already uses it elsewhere')).toBeTruthy();
  });

  it('sends once every question has an answer, an option or Other with text', async () => {
    const onSubmit = vi.fn(async (_: string[]) => {});
    render(<QuestionPicker questions={questions} onSubmit={onSubmit} submitLabel="Send answers" />);
    const send = screen.getByRole('button', { name: /Send answers/ });
    expect(send.hasAttribute('disabled')).toBe(true);
    expect(send.textContent).toContain('2 left');

    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Which grid should the table use?' })).getByRole('radio', { name: 'Shared DataGrid' }));
    const second = screen.getByRole('radiogroup', { name: 'Should Reject need a reason?' });
    fireEvent.click(within(second).getByRole('radio', { name: 'Other' }));
    expect(send.hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(second).getByRole('textbox', { name: 'Your answer' }), { target: { value: 'Only when rejecting a paid request' } });
    expect(send.hasAttribute('disabled')).toBe(false);

    fireEvent.click(send);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(['Shared DataGrid', 'Only when rejecting a paid request']));
  });

  it('a single question with a free answer only, for an agent question with no options', async () => {
    const onSubmit = vi.fn(async (_: string[]) => {});
    render(<QuestionPicker questions={[{ question: 'Which API version?', options: [] }]} onSubmit={onSubmit} submitLabel="Answer" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'v2' } });
    fireEvent.click(screen.getByRole('button', { name: /Answer/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(['v2']));
  });
});
