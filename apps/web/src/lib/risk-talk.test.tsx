import { describe, expect, it } from 'vitest';
import type { ActivityItem, StoredEvent } from './api';
import { answeredRisks, riskAnswers, riskQuestion, riskTalk } from './risk-talk';

let seq = 0;
const at = (n: number) => new Date(Date.parse('2026-12-24T10:00:00Z') + n * 1000).toISOString();
const event = (n: number, e: Record<string, unknown>) => ({ seq: ++seq, event: { jobId: 'j', actor: { id: 'me' }, at: at(n), ...e } }) as unknown as StoredEvent;
const sent = (n: number, id: string, body: string) => event(n, { type: 'message.queued', messageId: id, body });
const said = (n: number, text: string, kind = 'text') => ({ seq: ++seq, phaseRunId: null, kind, payload: { text }, at: at(n) }) as unknown as ActivityItem;

describe('what the operator said about a risk (plan 76)', () => {
  it('reads the answers back from the messages that sent them, the last one standing', () => {
    const first = riskAnswers([{ head: 'When does it open?', answer: 'Always' }, { head: 'Arabic?', answer: 'English only,\nas today' }]);
    expect(first).toBe('Answers to risks in the plan:\n\n1. When does it open?\n   Answer: Always\n\n2. Arabic?\n   Answer: English only,\n   as today\n\n'
      + 'Revise the plan with these answers: keep the headline of each of these risks, say in its detail what was decided, and take its options out.');
    const answers = answeredRisks([sent(1, 'm1', first), sent(2, 'm2', 'Arabic?\n   Answer: no'), sent(3, 'm3', riskAnswers([{ head: 'When does it open?', answer: 'Only when hidden' }]))]);
    expect([...answers]).toEqual([['When does it open?', 'Only when hidden'], ['Arabic?', 'English only,\nas today']]);
  });

  it('a question about a risk stands with the last thing the agent said in that turn', () => {
    const ask = riskQuestion('Arabic?', 'What does the guide say?');
    expect(ask).toBe('About the risk "Arabic?" in the plan:\n\nWhat does the guide say?\n\nOnly explain. This is a question, not a decision: do not change the plan.');
    const events = [
      sent(1, 'm1', ask), sent(1, 'm0', riskQuestion('Other risk', 'Why?')),
      event(2, { type: 'turn.started', phaseId: 'plan', purpose: 'discussion' }), event(3, { type: 'message.delivered', messageId: 'm1' }),
      event(9, { type: 'turn.ended' }), sent(20, 'm2', riskQuestion('Arabic?', 'Who decides?')),
    ];
    const activity = [said(0, 'Before'), said(4, 'Let me look.'), said(5, 'x', 'tool_use'), said(6, 'Both languages.'), said(30, 'Later')];
    expect(riskTalk(events, activity, 'Arabic?')).toEqual({ replying: true, lines: [{ from: 'you', text: 'What does the guide say?' }, { from: 'agent', text: 'Both languages.' }, { from: 'you', text: 'Who decides?' }] });
  });

  it('points to the chat when the turn ended without a word', () => {
    const events = [sent(1, 'm1', riskQuestion('Arabic?', 'Why?')), event(2, { type: 'message.delivered', messageId: 'm1' }), event(3, { type: 'turn.ended' })];
    expect(riskTalk(events, [], 'Arabic?')).toEqual({ replying: false, lines: [{ from: 'you', text: 'Why?' }, { from: 'agent', text: 'The reply is in the chat.' }] });
  });
});
