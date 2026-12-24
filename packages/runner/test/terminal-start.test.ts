import { describe, it, expect } from 'vitest';
import type { JobState } from '@runner-next/core';
import { runTerminal, type TerminalDeps } from '../src/terminal.js';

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
