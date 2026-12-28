import type { ActivityItem, StoredEvent } from './api';
import { REPLY_IN_CHAT, type TalkLine } from './question-talk';

export interface RiskTalk { lines: TalkLine[]; /** The agent has not replied to the last one yet. */ replying: boolean }

/** A risk reads as an optional [Tag], a headline and its detail: split at a colon in the first sentence, else after that sentence. */
export function riskParts(risk: string): { tag: string | null; head: string; detail: string } {
  const tagged = /^\[([^\]]{1,30})\]\s*/.exec(risk.trim());
  const tag = tagged ? tagged[1]!.trim() : null;
  const text = risk.trim().slice(tagged?.[0].length ?? 0);
  const sentence = /^(.+?(?<!\b(?:Ref|No|vs|etc|e\.g|i\.e))[.!?])(\s|$)/is.exec(text)?.[1] ?? text;
  const colon = text.indexOf(': ');
  if (colon > 0 && colon < sentence.length) {
    const detail = text.slice(colon + 2);
    return { tag, head: text.slice(0, colon), detail: detail.charAt(0).toUpperCase() + detail.slice(1) };
  }
  return { tag, head: sentence, detail: text.slice(sentence.length).trim() };
}

const ANSWERS = 'Answers to risks in the plan:\n\n';
const ANSWERS_END = '\n\nRevise the plan with these answers: keep the headline of each of these risks, say in its detail what was decided, and take its options out.';
const INDENT = '\n   ';

/** The operator's answers to risks as one message; `answeredRisks` reads it back. */
export function riskAnswers(answers: Array<{ head: string; answer: string }>): string {
  return ANSWERS + answers.map((a, i) => `${i + 1}. ${a.head}${INDENT}Answer: ${a.answer.split('\n').join(INDENT)}`).join('\n\n') + ANSWERS_END;
}

/** What the operator answered each risk with, by its headline: read from what they sent, never from what the agent wrote. */
export function answeredRisks(events: StoredEvent[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const { event: e } of events) {
    if (e.type !== 'message.queued' || !e.body.startsWith(ANSWERS) || !e.body.endsWith(ANSWERS_END)) continue;
    for (const block of e.body.slice(ANSWERS.length, -ANSWERS_END.length).split(/\n\n(?=\d+\. )/)) {
      const m = /^\d+\. (.*?)\n {3}Answer: (.*)$/s.exec(block);
      if (m) out.set(m[1]!, m[2]!.split(INDENT).join('\n'));
    }
  }
  return out;
}

const ABOUT = (head: string) => `About the risk "${head}" in the plan:\n\n`;
const ONLY_EXPLAIN = '\n\nOnly explain. This is a question, not a decision: do not change the plan.';

export const riskQuestion = (head: string, question: string) => ABOUT(head) + question + ONLY_EXPLAIN;

/** What ends the agent's turn: its own end, the phase's, or the loss of its runner. */
const TURN_OVER = new Set(['turn.ended', 'phase.succeeded', 'phase.failed', 'lease.released']);

/** What was asked about a risk, each with the last thing the agent said in the turn that got the question. */
export function riskTalk(events: StoredEvent[], activity: ActivityItem[], head: string): RiskTalk {
  let replying = false;
  const lines = events.flatMap(({ event: e }): TalkLine[] => {
    if (e.type !== 'message.queued' || !e.body.startsWith(ABOUT(head)) || !e.body.endsWith(ONLY_EXPLAIN)) return [];
    const you: TalkLine = { from: 'you', text: e.body.slice(ABOUT(head).length, -ONLY_EXPLAIN.length) };
    const got = events.findIndex(x => x.event.type === 'message.delivered' && x.event.messageId === e.messageId);
    const over = got < 0 ? undefined : events.slice(got).find(x => TURN_OVER.has(x.event.type));
    replying = !over;
    if (!over) return [you];
    const from = Date.parse(events[got]!.event.at);
    const to = Date.parse(over.event.at);
    const said = activity.filter(a => a.kind === 'text' && Date.parse(a.at) >= from && Date.parse(a.at) <= to).at(-1);
    return [you, { from: 'agent', text: typeof said?.payload.text === 'string' ? said.payload.text : REPLY_IN_CHAT }];
  });
  return { lines, replying };
}
