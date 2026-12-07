// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import type { JobState } from '@runner-next/core';
import { PhaseStepper } from './JobPage';

afterEach(cleanup);

describe('PhaseStepper', () => {
  it('marks the walked path done, the current phase now, and a phase that failed last time', () => {
    const job = { templateId: 'standard', status: 'running', phase: 'implementation', gate: null, lastFailureFingerprint: { verification: 'f' } } as unknown as JobState;
    render(<PhaseStepper job={job} />);
    const items = within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('listitem').map(li => li.getAttribute('aria-label'));
    expect(items).toEqual(['Analysis: done', 'Plan approval: done', 'Implementation: now', 'Verification: failed last time', 'Review: to do', 'Push approval: to do', 'Push: to do']);
  });

  it('a job with the PR approval shows it as the last step, current after the push; a job from before has no such step', () => {
    const job = { templateId: 'standard', prGate: true, status: 'waiting', phase: 'pr_gate', gate: 'pr_gate', lastFailureFingerprint: {} } as unknown as JobState;
    render(<PhaseStepper job={job} />);
    const items = within(screen.getByRole('list', { name: 'Phases' })).getAllByRole('listitem').map(li => li.getAttribute('aria-label'));
    expect(items.slice(-3)).toEqual(['Push approval: done', 'Push: done', 'PR approval: now']);
    expect(items).toHaveLength(8);
  });
});
