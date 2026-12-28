// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { riskAnswers } from '../lib/risk-talk';
import { PlanView } from './PlanView';

afterEach(cleanup);

const plan = (over: Record<string, unknown> = {}) => JSON.stringify({
  summary: 'Export the visible columns', steps: [{ title: 'Pop-up', detail: 'd', files: [] }], readiness: 'ready',
  risks: ['[Release] Wait for the backend: not deployed', '[Business gap] When does it open?: the ticket says two things', '[Business gap] Arabic?: the guide asks for it'],
  riskOptions: [{ risk: 2, options: ['Only when hidden', 'Always'], recommended: 'Only when hidden', why: 'The newest answer' }, { risk: 3, options: ['English only', 'Both'], recommended: 'English only' }], ...over,
});
type Props = Partial<Parameters<typeof PlanView>[0]>;
const show = (props: Props = {}) => {
  const onAnswer = vi.fn(async (_: string) => {});
  const view = (p: Props) => <PlanView content={plan()} revision={1} approved={false} canRevise={false} onRevise={async () => {}} onAnswer={onAnswer} {...p} />;
  const r = render(view(props));
  return { onAnswer, again: (p: Props) => r.rerender(view(p)) };
};
const box = () => within(screen.getByRole('region', { name: 'Risks' }));
const button = (name: string | RegExp) => box().getByRole('button', { name }) as HTMLButtonElement;

describe('the risk box (plan 76)', () => {
  it('stands above the plan while there is something to answer, and says it is optional', () => {
    show();
    expect(screen.getAllByRole('region', { name: 'Risks' })).toHaveLength(1);
    expect(box().getByText('2 you can answer')).toBeTruthy();
    expect(box().getByText(/You can approve without answering/)).toBeTruthy();
    const order = screen.getByRole('region', { name: 'Risks' }).compareDocumentPosition(screen.getByRole('region', { name: 'At a glance' }));
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens one at a time, and folds the risks with nothing to answer', () => {
    show();
    expect(box().getAllByRole('radiogroup')).toHaveLength(1);
    expect(box().getByRole('radiogroup', { name: 'When does it open?' })).toBeTruthy();
    expect(box().queryByText('Wait for the backend')).toBeNull();
    fireEvent.click(button(/1 more risk/));
    expect(box().getByText('Wait for the backend')).toBeTruthy();
    fireEvent.click(button(/Arabic\?/));
    expect(box().getByRole('radiogroup', { name: 'Arabic?' })).toBeTruthy();
    expect(box().getAllByRole('radiogroup')).toHaveLength(1);
  });

  it('sends one answer and leaves the other for later', async () => {
    const { onAnswer } = show();
    expect(button('Send answers').disabled).toBe(true);
    fireEvent.click(box().getByRole('radio', { name: 'Always' }));
    expect(box().getByText('Always')).toBeTruthy();
    expect(box().getByText('1 picked, not sent yet')).toBeTruthy();
    fireEvent.click(button('Send 1 answer'));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(riskAnswers([{ head: 'When does it open?', answer: 'Always' }])));
  });

  it('takes an answer in the operator\'s own words, and a change before it is sent', async () => {
    const { onAnswer } = show();
    fireEvent.click(box().getByRole('radio', { name: 'Always' }));
    fireEvent.click(button('Change: When does it open?'));
    fireEvent.click(box().getByRole('radio', { name: 'Other' }));
    expect(button('Send answers').disabled).toBe(true);
    fireEvent.change(box().getByRole('textbox', { name: 'Your answer' }), { target: { value: 'Ask the user each time' } });
    fireEvent.click(button('Send 1 answer'));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith(riskAnswers([{ head: 'When does it open?', answer: 'Ask the user each time' }])));
  });

  it('keeps the picks when sending fails', async () => {
    const onAnswer = vi.fn(async () => { throw new Error('offline'); });
    show({ onAnswer });
    fireEvent.click(box().getByRole('radio', { name: 'Always' }));
    fireEvent.click(button('Send 1 answer'));
    await waitFor(() => expect(onAnswer).toHaveBeenCalled());
    await waitFor(() => expect(button('Send 1 answer').disabled).toBe(false));
  });

  it('goes back to its place once all are answered, and shows the answers', () => {
    show({ riskAnswered: new Map([['When does it open?', 'Always'], ['Arabic?', 'Both']]) });
    expect(box().queryByText(/you can answer/)).toBeNull();
    expect(box().queryByRole('button', { name: /Send/ })).toBeNull();
    expect(box().getAllByText('You answered:')).toHaveLength(2);
    expect(box().getByText('Wait for the backend')).toBeTruthy();
    const order = screen.getByRole('region', { name: 'Risks' }).compareDocumentPosition(screen.getByRole('region', { name: 'At a glance' }));
    expect(order & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('keeps an answered risk in sight while another is left, also when the new plan has no options for it', () => {
    show({ content: plan({ riskOptions: [{ risk: 3, options: ['English only', 'Both'], recommended: 'English only' }] }), riskAnswered: new Map([['When does it open?', 'Always']]) });
    expect(box().getByText('1 you can answer')).toBeTruthy();
    expect(box().getByText('You answered:').parentElement!.textContent).toContain('Always');
    expect(button(/1 more risk/)).toBeTruthy();
  });

  it('asks about any risk, shows the reply in the box, and decides nothing', async () => {
    const onAnswer = vi.fn(async (_: string) => {});
    const { again } = show({ onAnswer });
    fireEvent.click(button('Ask about: When does it open?'));
    fireEvent.change(box().getByRole('textbox', { name: 'Ask about: When does it open?' }), { target: { value: 'Who said so?' } });
    fireEvent.click(button('Ask'));
    await waitFor(() => expect(onAnswer.mock.calls[0]![0]).toMatch(/^About the risk "When does it open\?".*Who said so\?.*do not change the plan/s));
    again({ onAnswer, riskTalk: head => head === 'When does it open?' ? { replying: true, lines: [{ from: 'you', text: 'Who said so?' }] } : { replying: false, lines: [] } });
    expect(box().getByRole('status').textContent).toContain('The agent is replying');
    again({ onAnswer, riskTalk: head => head === 'When does it open?' ? { replying: false, lines: [{ from: 'you', text: 'Who said so?' }, { from: 'agent', text: 'The BA, on 14 December.' }] } : { replying: false, lines: [] } });
    expect(box().getByText('The BA, on 14 December.')).toBeTruthy();
    expect(box().getByText('2 you can answer')).toBeTruthy();
    fireEvent.click(button(/1 more risk/));
    expect(button('Ask about: Wait for the backend')).toBeTruthy();
  });

  it('once approved it says what the plan uses, and nothing can be picked, sent or asked', () => {
    show({ approved: true, riskAnswered: new Map([['Arabic?', 'Both']]) });
    expect(box().getByText('You answered:').parentElement!.textContent).toContain('Both');
    expect(box().getByText('The plan uses:').parentElement!.textContent).toContain('Only when hidden');
    expect(box().queryByRole('radiogroup')).toBeNull();
    expect(box().queryByRole('button')).toBeNull();
  });

  it('a plan with no options reads as it did, with Ask on each risk', () => {
    show({ content: plan({ riskOptions: undefined }) });
    expect(box().getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual(['Ask about: Wait for the backend', 'Ask about: When does it open?', 'Ask about: Arabic?']);
    expect(box().queryByText(/you can answer/)).toBeNull();
  });
});
