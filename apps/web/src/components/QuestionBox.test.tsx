// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { QuestionBox } from './QuestionBox';
import { TooltipProvider } from './shadcn/tooltip';

afterEach(cleanup);
const setup = (over: Partial<Parameters<typeof QuestionBox>[0]> = {}) => {
  const onAnswer = vi.fn(async (_: string) => {}), onAskBack = vi.fn(async (_: string) => {});
  render(<TooltipProvider><QuestionBox question="Hide or show them?" options={['Hide them', 'Show as read-only']} talk={[]} replying={false} onAnswer={onAnswer} onAskBack={onAskBack} {...over} /></TooltipProvider>);
  return { onAnswer, onAskBack };
};
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const write = (value: string) => fireEvent.change(box(), { target: { value } });
const pick = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));

describe('QuestionBox (plan 75)', () => {
  it('asks back with the text, and keeps the question', async () => {
    const { onAnswer, onAskBack } = setup();
    expect(button('Ask back').disabled).toBe(true);
    expect(button('Send answer').disabled).toBe(true);
    write('What happens to them now?');
    fireEvent.click(button('Ask back'));
    await waitFor(() => expect(onAskBack).toHaveBeenCalledWith('What happens to them now?'));
    expect(onAnswer).not.toHaveBeenCalled();
    await waitFor(() => expect(box().value).toBe(''));
  });

  it('answers with an option, an option and a note, or words of one\'s own', async () => {
    const { onAnswer } = setup();
    pick('Show as read-only');
    fireEvent.click(button('Send answer'));
    await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith('Show as read-only'));
    write('Keep them in the report too.');
    fireEvent.click(button('Send answer'));
    await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith('Show as read-only\n\nKeep them in the report too.'));
    write('Keep them in the report too.');
    pick('Show as read-only');
    expect(screen.getByRole('radio', { name: 'Show as read-only' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(button('Send answer'));
    await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith('Keep them in the report too.'));
  });

  it('keeps the text when it was refused', async () => {
    setup({ onAskBack: async () => { throw new Error('no'); } });
    write('Why?');
    fireEvent.click(button('Ask back'));
    await waitFor(() => expect(button('Ask back').disabled).toBe(false));
    expect(box().value).toBe('Why?');
  });

  it('shows the talk, and while the agent replies nothing can be sent', () => {
    setup({ talk: [{ from: 'you', text: 'What happens to them now?' }], replying: true });
    expect(screen.getByText('What happens to them now?')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('The agent is replying');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
  });

  it('a new question of the same talk starts with no option picked', () => {
    const props = { question: 'Hide or show them?', talk: [], replying: false, onAnswer: async () => {}, onAskBack: async () => {} };
    const { rerender } = render(<TooltipProvider><QuestionBox key="q1" options={['A', 'B']} {...props} /></TooltipProvider>);
    pick('A');
    rerender(<TooltipProvider><QuestionBox key="q2" options={['A', 'C']} {...props} /></TooltipProvider>);
    expect(screen.getByRole('radio', { name: 'A' }).getAttribute('aria-checked')).toBe('false');
  });
});
