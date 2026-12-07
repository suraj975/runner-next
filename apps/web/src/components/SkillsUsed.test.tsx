// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { SkillsUsed } from './SkillsUsed';

afterEach(cleanup);

const runs = [{ id: 'r1', phaseId: 'implementation', attemptNo: 1 }] as never;
const context = (extra: Record<string, unknown> = {}) => [{
  seq: 1, event: { type: 'phase.context', phaseRunId: 'r1', skills: [{ name: 'new-page', source: 'repo' }, { name: 'verify-before-reporting', source: 'library' }], instructions: ['CLAUDE.md'], ...extra },
}] as never;

describe('SkillsUsed', () => {
  it('lists each phase run\'s skills and instruction files', () => {
    render(<SkillsUsed events={context()} runs={runs} />);
    const s = within(screen.getByRole('region', { name: 'Skills used' }));
    expect(s.getByText('implementation #1')).toBeTruthy();
    expect(s.getByText('new-page')).toBeTruthy();
    expect(s.queryByText(/pull against the phase/)).toBeNull();
  });

  it('shows each clash with its sentence and fix, and each skill that replaced a shipped one', () => {
    render(<SkillsUsed runs={runs} events={context({
      clashes: [{ name: 'new-page', source: 'repo', code: 'commits', quote: 'When done, git commit the change.', fix: 'Remove it: the runner commits after verification.' }],
      replaces: [{ name: 'verify-before-reporting', source: 'library' }],
    })} />);
    const s = within(screen.getByRole('region', { name: 'Skills used' }));
    expect(s.getByText(/1 instruction pulls against the phase; the phase rules won/)).toBeTruthy();
    expect(s.getByText('“When done, git commit the change.”')).toBeTruthy();
    expect(s.getByText(/Remove it: the runner commits/)).toBeTruthy();
    expect(s.getByText(/verify-before-reporting \(library\) replaced the one shipped with Runner Next/)).toBeTruthy();
  });
});
