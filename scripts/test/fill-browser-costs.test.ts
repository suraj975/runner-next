import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDispatcher } from '../../packages/control-plane/src/dispatch.js';
import { LeaseStore } from '../../packages/control-plane/src/leases.js';
import { memoryStore } from '../../packages/control-plane/test/helpers.js';
import { JOB, completedRun } from '../../packages/core/test/fixtures.js';
import { fillBrowserCosts } from '../fill-browser-costs.js';

const cost = (usd: number) => ({ type: 'cost-state', totalCostUSD: usd, modelUsage: { m: { inputTokens: 5, outputTokens: 700, cacheReadInputTokens: 9000 } } });
const said = (model: string, at: string) => ({ type: 'assistant', timestamp: at, message: { model } });

function setup(logs: Record<string, object[]>, dir = '-home-sara--runner-next-ui-check-workspace') {
  const { db, store } = memoryStore();
  store.append(JOB, completedRun());
  const dispatcher = createDispatcher({ store, leases: new LeaseStore(db, { ttlMs: 1000 }), clock: () => '2031-01-01T00:00:00.000Z', onEvents: () => {} });
  const claudeDir = mkdtempSync(join(tmpdir(), 'rn-fill-'));
  mkdirSync(join(claudeDir, 'projects', dir), { recursive: true });
  for (const [id, lines] of Object.entries(logs)) writeFileSync(join(claudeDir, 'projects', dir, `${id}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  const fill = (write: boolean) => fillBrowserCosts({ db, dispatcher, claudeDir, write });
  const costs = () => db.prepare("SELECT job_id, model, usd, output_tokens, source, created_at, stage FROM costs WHERE stage = 'ui_check'").all();
  return { db, store, fill, costs };
}

const session = [
  { type: 'user', timestamp: '2026-12-10T09:00:00.000Z', message: { content: `Check the job ${JOB} in the browser` } },
  said('claude-opus-5-5', '2026-12-10T09:01:00.000Z'), said('claude-sonnet-5-5', '2026-12-10T09:02:00.000Z'), said('claude-opus-5-5', '2026-12-10T09:20:00.000Z'), cost(4.5),
];

describe('filling in what past browser work cost (plan 81)', () => {
  it('adds nothing until told to write, then gives each session to the job its log names, when it ran', () => {
    const { fill, costs, store } = setup({ s1: session });
    const before = store.load(JOB)!.spentUsd;
    expect(fill(false)).toEqual({ found: [{ jobId: JOB, ticketKey: expect.any(String), at: '2026-12-10T09:20:00.000Z', model: 'claude-opus-5-5', usd: 4.5 }], recorded: 0, skipped: [] });
    expect(costs()).toEqual([]);
    fill(true);
    expect(costs()).toEqual([{ job_id: JOB, model: 'claude-opus-5-5', usd: 4.5, output_tokens: 700, source: 'reported', created_at: '2026-12-10T09:20:00.000Z', stage: 'ui_check' }]);
    expect(store.load(JOB)!.spentUsd).toBe(before + 4.5);
  });

  it('leaves a session alone whose cost is there, so it can run again', () => {
    const { fill, costs } = setup({ s1: session });
    fill(true);
    expect(fill(true)).toEqual({ found: [], recorded: 1, skipped: [] });
    expect(costs()).toHaveLength(1);
  });

  it('says which logs it left out: no job or two, no cost, or a model it knows no price for', () => {
    const { fill } = setup({
      nobody: [{ type: 'user', timestamp: '2026-12-10T09:00:00.000Z', message: { content: 'hello' } }, said('claude-opus-5-5', '2026-12-10T09:01:00.000Z'), cost(1)],
      unpaid: session.slice(0, -1),
      other: [session[0]!, said('kimi-k3', '2026-12-10T09:01:00.000Z'), cost(1)],
    });
    const r = fill(true);
    expect(r.found).toEqual([]);
    expect(r.skipped.map(s => [s.sessionId, s.why]).sort()).toEqual([['nobody', 'it names 0 jobs'], ['other', 'kimi-k3 has no known price'], ['unpaid', 'no cost in it']]);
  });

  it('reads the logs of browser sessions only', () => {
    expect(setup({ s1: session }, '-home-sara-projects-demo').fill(true)).toEqual({ found: [], recorded: 0, skipped: [] });
  });
});
