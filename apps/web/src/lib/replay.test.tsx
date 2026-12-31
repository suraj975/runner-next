import { describe, it, expect } from 'vitest';
import { replayLines, type ReplayStep } from './replay';

const step = (kind: ReplayStep['kind'], at: number, minutes: number): ReplayStep => ({ kind, at, minutes });
const wide = (n: number) => Math.round(n * 10) / 10;

describe('laying out a job step by step (plan 82)', () => {
  it('makes each block as wide as its time and leaves room for the end', () => {
    const [line, ...rest] = replayLines({ steps: [step('analysis', 0, 10), step('implementation', 10, 30)], openMinutes: 41, prAt: null });
    expect(rest).toEqual([]);
    expect(line!.blocks.map(b => [b.kind, wide(b.x), wide(b.width)])).toEqual([['analysis', 0, 20], ['implementation', 20, 60]]);
    expect(wide(line!.end!)).toBe(80);
  });

  it('draws a wait of 25 minutes or more as a gap of one size, and leaves a shorter one out', () => {
    const [line] = replayLines({ steps: [step('analysis', 0, 10), step('chat', 20, 1), step('implementation', 60, 10)], openMinutes: 600, prAt: null });
    expect(line!.blocks.map(b => [b.kind, b.minutes])).toEqual([['analysis', 10], ['chat', 1], ['wait', 39], ['implementation', 10], ['wait', 530]]);
    const waits = line!.blocks.filter(b => b.kind === 'wait');
    expect(waits[0]!.width).toBe(waits[1]!.width);
  });

  it('goes on to the next line with the rest of a block', () => {
    const steps = Array.from({ length: 30 }, (_, i) => step(i % 2 ? 'browser' : 'implementation', i * 10, 10));
    const lines = replayLines({ steps, openMinutes: 300, prAt: null });
    expect(lines).toHaveLength(3);
    for (const l of lines) for (const b of l.blocks) expect(b.x + b.width).toBeLessThanOrEqual(100.001);
    const shown = lines.flatMap(l => l.blocks).reduce((n, b) => n + b.width, 0);
    const [first] = lines[0]!.blocks;
    expect(wide(shown)).toBe(wide(first!.width * 30));
    expect(lines.filter(l => l.end !== null)).toHaveLength(1);
  });

  it('marks the first pull request where it was made: in a block, at the start of a wait, or at the end', () => {
    const at = (prAt: number) => { const [l] = replayLines({ steps: [step('implementation', 0, 10), step('review', 100, 10)], openMinutes: 111, prAt }); return [l!.pr, l!.blocks] as const; };
    const [inBlock, blocks] = at(5);
    expect(wide(inBlock!)).toBe(wide(blocks[0]!.width / 2));
    expect(at(40)[0]).toBe(blocks[1]!.x);
    expect(at(110.5)[0]).toBeCloseTo(blocks[2]!.x + blocks[2]!.width);
  });

  it('keeps a job with many waits readable', () => {
    const lines = replayLines({ steps: Array.from({ length: 60 }, (_, i) => step('chat', i * 100, 1)), openMinutes: 6000, prAt: null });
    expect(lines[0]!.blocks[0]!.width).toBeGreaterThan(0.5);
  });
});
