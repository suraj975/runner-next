export interface FlowNode { id: string; minutes: number; y: number; height: number }
export interface FlowBand { from: string; to: string; minutes: number; y1: number; y2: number; thickness: number }

/** Room for a name of one line on the left and of two on the right, however small the node. */
const LEFT_GAP = 16, RIGHT_GAP = 36;

/** Bands from each kind of work to what came of it, all as thick as their time; the longest work first. */
export function flow(links: Array<{ from: string; to: string; minutes: number }>, order: string[], height: number): { left: FlowNode[]; right: FlowNode[]; bands: FlowBand[] } {
  const some = links.filter(l => l.minutes > 0);
  const total = (side: 'from' | 'to', id: string) => some.filter(l => l[side] === id).reduce((n, l) => n + l.minutes, 0);
  const from = [...new Set(some.map(l => l.from))].sort((a, b) => total('from', b) - total('from', a));
  const to = order.filter(id => some.some(l => l.to === id));
  const spare = Math.max(LEFT_GAP * (from.length - 1), RIGHT_GAP * (to.length - 1));
  const scale = (height - spare) / some.reduce((n, l) => n + l.minutes, 0);
  const place = (side: 'from' | 'to', ids: string[]): FlowNode[] => {
    let y = ids.length === 1 ? spare / 2 : 0;
    return ids.map(id => {
      const node = { id, minutes: total(side, id), y, height: total(side, id) * scale };
      y += node.height + spare / (ids.length - 1);
      return node;
    });
  };
  const left = place('from', from), right = place('to', to);
  const y1 = new Map(left.map(n => [n.id, n.y])), y2 = new Map(right.map(n => [n.id, n.y]));
  const take = (at: Map<string, number>, id: string, thickness: number) => { const y = at.get(id)!; at.set(id, y + thickness); return y; };
  const bands = from.flatMap(f => to.flatMap(t => {
    const minutes = some.filter(l => l.from === f && l.to === t).reduce((n, l) => n + l.minutes, 0);
    const thickness = minutes * scale;
    return minutes ? [{ from: f, to: t, minutes, y1: take(y1, f, thickness), y2: take(y2, t, thickness), thickness }] : [];
  }));
  return { left, right, bands };
}
