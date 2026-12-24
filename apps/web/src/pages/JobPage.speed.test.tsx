// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { allowedActions, reduce, type JobEvent, type JobState } from '@runner-next/core';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const at = '2026-11-27T10:00:00.000Z';
const job = reduce(null, { jobId: 'j1', at, actor: { kind: 'user', id: 'alex' }, phaseRunId: null, type: 'job.created', ticketKey: 'ABC-1', repoId: 'r1', templateId: 'standard', prGate: true,
  config: { provider: 'claude', model: 'sonnet', reviewProvider: 'same', skills: [], capabilities: [], autoPush: false } } as unknown as JobEvent) as JobState;
const links = () => ({ jira: null, projects: [], code: null, rules: [], jobProjects: ['ABC'] });
let polls = 0;
let onActivity: (a: unknown) => void = () => {};
const answers: Record<string, unknown> = {
  // A new object each time, as from the network.
  job: async () => ({ job: structuredClone(job), allowedActions: allowedActions(job), gateSubject: null, phaseRuns: [], lease: null, workingCopy: 'kept', worktree: null, worktreeRemovedAt: null, links: links() }),
  jobs: async () => { polls++; return { jobs: [structuredClone(job)], cards: {} }; },
  repos: async () => [],
  models: () => new Promise(() => {}),
  activity: async () => Array.from({ length: 40 }, (_, i) => ({ seq: i + 1, phaseRunId: `pr${i}`, kind: 'text', payload: { text: `Message ${i} about ABC-${i} in src/app.ts` }, at })),
};
vi.mock('../lib/api', async original => ({
  ...await original<typeof import('../lib/api')>(),
  api: new Proxy({}, { get: (_t, name: string) => answers[name] ?? (async () => []) }),
}));
vi.mock('../lib/sse', () => ({ streamJob: (_id: string, _seq: number, on: { onActivity: (a: unknown) => void }) => { onActivity = on.onActivity; return () => {}; } }));
const reads = vi.hoisted(() => ({ n: 0 }));
vi.mock('../lib/links', async original => {
  const real = await original<typeof import('../lib/links')>();
  return { ...real, splitRefs: (...a: Parameters<typeof real.splitRefs>) => { reads.n++; return real.splitRefs(...a); } };
});

const { JobPage } = await import('./JobPage');
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('a long chat', () => {
  it('is not read for links again when the job list is polled, nor when the agent adds one message', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<JobPage id="j1" />);
    await screen.findByText(/Message 39 about/);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(reads.n).toBeGreaterThanOrEqual(40);

    const before = polls;
    reads.n = 0;
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(polls).toBeGreaterThan(before);
    // The header's own ticket key is read again; the 40 messages are not.
    expect(reads.n).toBeLessThan(10);

    reads.n = 0;
    act(() => onActivity({ seq: 41, phaseRunId: 'pr40', kind: 'text', payload: { text: 'Message 40 about ABC-40' }, at }));
    await screen.findByText(/Message 40 about/);
    expect(reads.n).toBeLessThan(10);
  });
});
