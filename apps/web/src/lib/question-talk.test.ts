import { describe, it, expect } from 'vitest';
import type { StoredEvent } from './api';
import { questionTalk, REPLY_IN_CHAT } from './question-talk';

let seq = 0;
const ev = (event: Record<string, unknown>) => ({ seq: ++seq, event: { at: '2026-12-24T10:00:00.000Z', ...event } }) as unknown as StoredEvent;
const asked = (questionId: string, more: Record<string, unknown> = {}) => ev({ type: 'question.asked', questionId, question: 'Hide or show?', options: [], ...more });
const back = (questionId: string, messageId: string, body: string) => ev({ type: 'question.asked_back', questionId, messageId, body });

describe('the talk about a question (plan 75)', () => {
  it('is empty for a question nobody asked back about, whatever was asked before', () => {
    expect(questionTalk([asked('q0'), back('q0', 'm0', 'old'), asked('q1')], 'q1', null)).toEqual([]);
  });

  it('follows the question back to the first, in the order said', () => {
    const events = [asked('q1'), back('q1', 'm1', 'What now?'), asked('q2', { follows: 'q1', reply: 'They stay.' }), back('q2', 'm2', 'Less work?'), asked('q3', { follows: 'q2', reply: 'Read-only.' })];
    expect(questionTalk(events, 'q3', null)).toEqual([
      { from: 'you', text: 'What now?' }, { from: 'agent', text: 'They stay.' }, { from: 'you', text: 'Less work?' }, { from: 'agent', text: 'Read-only.' },
    ]);
  });

  it('has no reply while the agent writes it, and says where it is when it was given in the chat', () => {
    const events = [asked('q1'), back('q1', 'm1', 'What now?'), back('q1', 'm2', 'And then?')];
    expect(questionTalk(events, 'q1', 'm2')).toEqual([{ from: 'you', text: 'What now?' }, { from: 'agent', text: REPLY_IN_CHAT }, { from: 'you', text: 'And then?' }]);
    expect(questionTalk(events, 'q1', null).at(-1)).toEqual({ from: 'agent', text: REPLY_IN_CHAT });
  });
});
