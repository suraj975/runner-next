import type { TimelineJob } from './api';

export type ReplayStep = TimelineJob['steps'][number];
/** Widths and places are parts of a line of 100. `at` is minutes after the job's start. */
export interface ReplayBlock { kind: ReplayStep['kind'] | 'wait'; at: number; minutes: number; x: number; width: number }
export interface ReplayLine { blocks: ReplayBlock[]; pr: number | null; end: number | null }

/** A shorter wait is left out: there is one between most steps. */
export const SHORTEST_WAIT = 25;
const WAIT = 6, END = 20, PER_LINE = 14, MOST_LINES = 4;

/** The job's steps and waits in order; what a line has no room for goes on on the next. */
export function replaySteps({ steps, openMinutes }: Pick<TimelineJob, 'steps' | 'openMinutes'>): Array<Pick<ReplayBlock, 'kind' | 'at' | 'minutes'>> {
  const items: Array<Pick<ReplayBlock, 'kind' | 'at' | 'minutes'>> = [];
  let end = 0;
  const wait = (until: number) => { if (until - end >= SHORTEST_WAIT) items.push({ kind: 'wait', at: end, minutes: until - end }); };
  for (const s of steps) {
    wait(s.at);
    items.push(s);
    end = s.at + s.minutes;
  }
  wait(openMinutes);
  return items;
}

export function replayLines(job: Pick<TimelineJob, 'steps' | 'openMinutes' | 'prAt'>): ReplayLine[] {
  const items = replaySteps(job);
  const fixed = items.filter(i => i.kind === 'wait').length * WAIT + END;
  const work = items.reduce((n, i) => n + (i.kind === 'wait' ? 0 : i.minutes), 0);
  const count = Math.max(Math.min(MOST_LINES, Math.ceil(items.length / PER_LINE)), Math.ceil(fixed / 60));
  const scale = (count * 100 - fixed) / work;
  const lines: ReplayLine[] = [{ blocks: [], pr: null, end: null }];
  let x = 0, marked = job.prAt === null;
  const next = () => { lines.push({ blocks: [], pr: null, end: null }); x = 0; };
  const mark = (at: number) => { lines.at(-1)!.pr = at; marked = true; };
  for (const item of items) {
    if (item.kind === 'wait') {
      if (x + WAIT > 100) next();
      if (!marked && job.prAt! < item.at + item.minutes) mark(x);
      lines.at(-1)!.blocks.push({ ...item, x, width: WAIT });
      x += WAIT;
      continue;
    }
    for (let left = item.minutes * scale; left > 1e-6;) {
      if (100 - x < 1e-6) next();
      const width = Math.min(left, 100 - x);
      const from = item.at + item.minutes - left / scale;
      if (!marked && job.prAt! <= from + width / scale) mark(x + Math.max(0, job.prAt! - from) * scale);
      lines.at(-1)!.blocks.push({ ...item, x, width });
      x += width;
      left -= width;
    }
  }
  if (!marked) mark(x);
  if (x + END > 100 + 1e-6) next();
  lines.at(-1)!.end = x;
  return lines;
}
