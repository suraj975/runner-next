import type { StoredEvent } from './api';

export interface TalkLine { from: 'you' | 'agent'; text: string }

type Asked = Extract<StoredEvent['event'], { type: 'question.asked' }>;
type AskedBack = Extract<StoredEvent['event'], { type: 'question.asked_back' }>;

/** A runner that restarted answers in a chat turn, which leaves no reply on the question. */
export const REPLY_IN_CHAT = 'The reply is in the chat.';

/** What was said about a pending question before its answer (plan 75), the first first. `askedBack`: the message the agent is replying to now. */
export function questionTalk(events: StoredEvent[], questionId: string, askedBack: string | null): TalkLine[] {
  const asked = new Map(events.flatMap(({ event }) => event.type === 'question.asked' ? [[event.questionId, event as Asked] as const] : []));
  const chain: Asked[] = [];
  for (let q = asked.get(questionId); q; q = q.follows ? asked.get(q.follows) : undefined) chain.unshift(q);
  return chain.flatMap((q, i) => {
    const backs = events.flatMap(({ event }) => event.type === 'question.asked_back' && event.questionId === q.questionId ? [event as AskedBack] : []);
    return backs.flatMap((b, j): TalkLine[] => {
      const reply = j === backs.length - 1 ? chain[i + 1]?.reply : undefined;
      return [{ from: 'you', text: b.body || 'You sent files.' }, ...(b.messageId === askedBack ? [] : [{ from: 'agent' as const, text: reply ?? REPLY_IN_CHAT }])];
    });
  });
}
