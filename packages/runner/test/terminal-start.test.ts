import { describe, it, expect } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { JobState } from '@runner-next/core';
import { claudeTerminal, runTerminal, type TerminalDeps, type TerminalRequest } from '../src/terminal.js';
import { tempDir } from './gitutil.js';

const job = { id: 'j1', status: 'needs_input', terminal: { by: 'browser_check', purpose: 'ui_check' } } as unknown as JobState;
const run = (script: string, times: { idleMs?: number; startMs?: number }) => runTerminal({
  cfg: { controlPlaneUrl: 'http://127.0.0.1:9', token: 't', pollSeconds: 0.02 } as TerminalDeps['cfg'],
  client: { inbox: async () => ({ job }), report: async () => {} } as unknown as TerminalDeps['client'],
  spec: () => ({ file: process.execPath, args: ['-e', script], env: { PATH: process.env.PATH ?? '' } }), log: () => {},
}, { provider: 'claude', job, generation: 1, worktree: process.cwd(), profile: {}, allowedDomains: [], access: 'read', model: '', sessionId: null, writablePaths: [], deniedReadPaths: [], env: {}, ...times } as unknown as Parameters<typeof runTerminal>[1]);

describe('a terminal that must start', () => {
  it('is ended as not started when nothing at all is printed', async () => {
    expect(await run('setInterval(() => {}, 1000)', { idleMs: 60_000, startMs: 300 })).toBe('not_started');
  });

  it('gets the usual quiet time once it has printed', async () => {
    expect(await run('console.log("hi"); setInterval(() => {}, 1000)', { idleMs: 2500, startMs: 2000 })).toBe('stalled');
  });
});

describe('the cost of a browser session (plan 80)', () => {
  const session = async (over: Partial<TerminalRequest>, writes = true) => {
    const config = tempDir('rn-claude-');
    mkdirSync(join(config, 'projects', '-w'), { recursive: true });
    const reports: Array<{ phaseRunId: unknown; event: Record<string, unknown> }> = [];
    const logs: string[] = [];
    let asked: TerminalRequest | null = null;
    await runTerminal({
      cfg: { controlPlaneUrl: 'http://127.0.0.1:9', token: 't', pollSeconds: 0.02 } as TerminalDeps['cfg'],
      client: { inbox: async () => ({ job }), report: async (_j: string, _g: number, phaseRunId: unknown, events: Array<Record<string, unknown>>) => { for (const event of events) reports.push({ phaseRunId, event }); } } as unknown as TerminalDeps['client'],
      spec: r => {
        asked = r;
        const line = JSON.stringify({ type: 'cost-state', sessionId: r.newSessionId, totalCostUSD: 1.47, modelUsage: { m: { inputTokens: 56, outputTokens: 9956, cacheReadInputTokens: 2254382 } } });
        const file = join(config, 'projects', '-w', `${r.newSessionId}.jsonl`);
        return { file: process.execPath, args: ['-e', writes ? `require('fs').writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(line + '\n')})` : ''], env: { PATH: process.env.PATH ?? '', CLAUDE_CONFIG_DIR: config } };
      }, log: l => { logs.push(l); },
    }, { provider: 'claude', job, generation: 1, worktree: process.cwd(), profile: {}, allowedDomains: [], access: 'read', model: 'claude-opus-5-6', sessionId: null, writablePaths: [], deniedReadPaths: [], env: {},
      purpose: 'ui_check', uiCheck: { mcpConfigPath: '/m', brief: 'b' }, ...over } as unknown as Parameters<typeof runTerminal>[1]);
    return { asked: asked as unknown as TerminalRequest, costs: reports.filter(r => r.event.type === 'cost.recorded'), logs };
  };

  it('is recorded once the session ends, from what Claude Code saved, for a check and for a look', async () => {
    for (const purpose of ['ui_check', 'browser_question'] as const) {
      const { asked, costs } = await session({ purpose });
      expect(asked.newSessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(costs).toEqual([{ phaseRunId: null, event: { type: 'cost.recorded', stage: 'ui_check', provider: 'claude', model: 'claude-opus-5-6', usd: 1.47, source: 'reported', inputTokens: 56, outputTokens: 9956, cachedTokens: 2254382 } }]);
      const args = claudeTerminal({ ...asked, env: {} }).args;
      expect(args[args.indexOf('--session-id') + 1]).toBe(asked.newSessionId);
    }
  });

  it('has no price for another maker\'s model, says so when nothing was saved, and leaves the job\'s own session alone', async () => {
    expect((await session({ provider: 'moonshot' as TerminalRequest['provider'] })).costs[0]!.event).toMatchObject({ usd: 0, source: 'estimated', outputTokens: 9956 });
    const none = await session({}, false);
    expect(none.costs).toEqual([]);
    expect(none.logs.join('\n')).toMatch(/left no cost/);
    const own = await session({ purpose: 'session', uiCheck: undefined });
    expect(own.asked.newSessionId).toBeUndefined();
    expect(own.costs).toEqual([]);
  });
});
