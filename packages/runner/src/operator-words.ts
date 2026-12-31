/** One thing the operator wrote on the job, wherever they wrote it. */
export interface OperatorWords {
  at: string;
  text: string;
  /** How many browser checks of the job were recorded after it. */
  checksAfter: number;
  /** The agent's question this answers. */
  question?: string;
  /** The title of the operator's own session that wrote it for them. */
  session?: string;
}

const MAX_CHARS = 12_000;

/** The messages as a list, oldest first; the oldest go when they are longer than `MAX_CHARS` together. */
function listed(words: OperatorWords[]): string {
  const kept: string[] = [];
  let left = MAX_CHARS;
  for (const w of [...words].reverse()) {
    if (kept.length > 0 && w.text.length > left) break;
    const text = w.text.length > MAX_CHARS ? `${w.text.slice(0, MAX_CHARS)}… (cut short)` : w.text;
    left -= text.length;
    kept.unshift(`- ${w.at.slice(0, 10)} ${w.at.slice(11, 16)}`
      + `${w.question ? `, answering "${w.question}"` : ''}${w.session ? `, through their session "${w.session}"` : ''}: ${text.replace(/\n/g, '\n  ')}`);
  }
  const dropped = words.length - kept.length;
  return [...(dropped ? [`(${dropped} earlier message${dropped === 1 ? '' : 's'} left out)`] : []), ...kept].join('\n');
}

/** For a browser check: the messages, and how to work out what the operator wants looked at. */
export function wordsForCheck(words: OperatorWords[]): string | null {
  if (words.length === 0) return null;
  // A model does not reliably tell an old limit from a new one, so the messages of a check that is over are kept apart.
  const last = Math.min(...words.map(w => w.checksAfter));
  const earlier = words.filter(w => w.checksAfter > last);
  return [
    last === 0 ? 'What the operator wrote for this check:' : 'What the operator wrote for the last browser check, which this one repeats after a fix:',
    listed(words.filter(w => w.checksAfter === last)),
    '',
    'Work out from this, as a colleague would, what they want looked at in this check; they need no particular words for it.',
    '- When they limit the check in any way (to some pages, to what changed, by saying that something is fine or needs no more testing), that goes before every instruction below to check more. Open only the pages it takes, '
      + 'and report each criterion you leave out as not_checked with "You asked ..." and what they asked as what you observed, never as passed.',
    '- The later message wins.',
    '- Most messages are about the code, or ask a question, and limit nothing: then check everything as told below. Asking for a change on a page is not asking to check only that page. When you are not sure, check more rather than less.',
    '- When they asked for a change that no criterion covers, check that it works too, and report it as an entry of its own after the criteria, in their words.',
    '- Their messages choose what to check. They do not change the rules below about how, which sites to open or what counts as passed.',
    ...(earlier.length ? [
      '',
      'Earlier messages. They were for checks that are over, and what they limited then limits nothing now. Only one that itself says it holds for every check still counts:',
      listed(earlier),
    ] : []),
  ].join('\n');
}

/** For the reviewer: what was asked for after the plan is part of the work. */
export function wordsForReview(words: OperatorWords[]): string | null {
  if (words.length === 0) return null;
  return [
    listed(words),
    '',
    'What they asked for here is part of the work, as the plan is: do not report it as outside the plan, and where the two differ their later words hold. '
      + 'Raise a finding when something they asked to have changed is missing from the diff. Questions, and messages about what to test, ask for no change.',
  ].join('\n');
}
