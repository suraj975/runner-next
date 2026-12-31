import { describe, it, expect } from 'vitest';
import { flow } from './flow';

const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 5);

describe('laying out where the time ended up (plan 83)', () => {
  const f = flow([
    { from: 'browser', to: 'merged', minutes: 300 }, { from: 'build', to: 'merged', minutes: 60 }, { from: 'browser', to: 'open', minutes: 120 }, { from: 'chat', to: 'open', minutes: 20 },
  ], ['merged', 'open'], 350);

  it('puts the longest work first, keeps the order of the results, and leaves out what has no time', () => {
    expect(f.left.map(n => [n.id, n.minutes])).toEqual([['browser', 420], ['build', 60], ['chat', 20]]);
    expect(f.right.map(n => [n.id, n.minutes])).toEqual([['merged', 360], ['open', 140]]);
    expect(flow([{ from: 'chat', to: 'open', minutes: 0 }, { from: 'build', to: 'open', minutes: 5 }], ['merged', 'open'], 350).left).toHaveLength(1);
  });

  it('makes heights and bands as thick as their time on both sides, inside the height', () => {
    const scale = f.left[0]!.height / 420;
    for (const n of [...f.left, ...f.right]) near(n.height, n.minutes * scale);
    for (const b of f.bands) near(b.thickness, b.minutes * scale);
    for (const n of f.right) near(f.bands.filter(b => b.to === n.id).reduce((s, b) => s + b.thickness, 0), n.height);
    near(f.left.at(-1)!.y + f.left.at(-1)!.height, 350);
    near(f.right.at(-1)!.y + f.right.at(-1)!.height, 350);
    // Bands leave and arrive one under the other.
    const merged = f.bands.filter(b => b.to === 'merged');
    near(merged[1]!.y2, merged[0]!.y2 + merged[0]!.thickness);
  });

  it('leaves room for a name between the smallest nodes', () => {
    const tiny = flow(['a', 'b', 'c', 'd', 'e', 'f'].flatMap((from, i) => ['w', 'x', 'y', 'z'].map(to => ({ from, to, minutes: i === 0 && to === 'w' ? 10_000 : 0.1 }))), ['w', 'x', 'y', 'z'], 350);
    const middles = (nodes: typeof tiny.left) => nodes.map(n => n.y + n.height / 2);
    middles(tiny.left).slice(1).forEach((y, i) => expect(y - middles(tiny.left)[i]!).toBeGreaterThanOrEqual(16));
    middles(tiny.right).slice(1).forEach((y, i) => expect(y - middles(tiny.right)[i]!).toBeGreaterThanOrEqual(34));
  });
});
