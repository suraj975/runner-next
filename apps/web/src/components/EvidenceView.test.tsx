// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, within, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { JobState } from '@runner-next/core';
import { EvidenceView, failuresToFixRoute } from './EvidenceView';

afterEach(cleanup);

const plan = JSON.stringify({ acceptanceCriteria: ['Search needs both dates', 'Reject asks for a reason'], steps: [{ title: 'API' }, { title: 'Reject modal' }] });
const report = JSON.stringify({
  steps: [{ title: 'API', status: 'done', note: 'controller added' }, { title: 'Reject modal', status: 'partial', note: 'no test' }],
  acceptance: [{ criterion: 'Search needs both dates', status: 'met', evidence: 'useSearch.test.ts "disables search"' }, { criterion: 'Reject asks for a reason', status: 'partly', evidence: 'modal done, untested' }],
});
const review = JSON.stringify({ verdict: 'approve', acceptance: [{ criterion: 'Search needs both dates', status: 'met', note: 'checked in the hook' }, { criterion: 'Reject asks for a reason', status: 'not_checked', note: 'visual' }] });
const verification = JSON.stringify({ status: 'pass', failure: null, headCommit: 'h', checks: [{ name: 'lint', exitCode: 0, durationMs: 4200, timedOut: false, outputTail: 'All files pass linting.' }] });
const uiContent = (extra: Record<string, unknown> = {}) => JSON.stringify({
  source: 'claude-in-chrome', url: 'http://localhost:5055/en', commit: 'old', summary: '', checkedAt: '2026-11-24T10:00:00Z',
  criteria: [{ criterion: 'Search needs both dates', status: 'passed', observed: 'disabled until both set', screenshots: [{ fileId: 'f1', name: 'dates.png' }] },
    { criterion: 'Reject asks for a reason', status: 'failed', observed: 'closes at once', screenshots: [] },
    { criterion: 'Uses the shared Alert', status: 'code_level', observed: 'component choice is not visible', screenshots: [] }],
  ...extra,
});
const criterionRow = (n: number) => within(screen.getByRole('list', { name: 'Criteria' })).getAllByRole('listitem')[n]!;

describe('EvidenceView', () => {
  it('shows each criterion collapsed, with a short status per source', () => {
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} />);
    const row = criterionRow(0);
    const button = within(row).getByRole('button', { name: /Search needs both dates/ });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(row.textContent).toMatch(/✓ Implementer.*✓ Reviewer/);
    expect(row.textContent).not.toMatch(/disables search/);
    expect(criterionRow(1).textContent).toMatch(/~ Implementer.*– Reviewer/);
  });

  it('opening a criterion shows each source\'s note under its label', () => {
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} />);
    fireEvent.click(within(criterionRow(0)).getByRole('button', { name: /Search needs both dates/ }));
    const row = criterionRow(0);
    expect(within(row).getByRole('button', { name: /Search needs both dates/ }).getAttribute('aria-expanded')).toBe('true');
    const impl = within(row).getByRole('group', { name: 'Implementer' });
    expect(impl.textContent).toMatch(/Implementer.*met.*disables search/);
    expect(within(row).getByRole('group', { name: 'Reviewer' }).textContent).toMatch(/Reviewer.*met.*checked in the hook/);
  });

  it('Expand all opens every criterion', () => {
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(criterionRow(1).textContent).toMatch(/Implementer.*partly.*modal done, untested.*Reviewer.*not checked.*visual/);
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();
  });

  it('tallies what each source found', () => {
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="old" uiCheck={{ artifactId: 'ui1', content: uiContent() }} />);
    const tally = screen.getByRole('list', { name: 'Tally' });
    expect(tally.textContent).toMatch(/1\s*\/\s*2.*Implementer met/);
    expect(tally.textContent).toMatch(/1\s*\/\s*2.*Reviewer met/);
    expect(tally.textContent).toMatch(/1\s*\/\s*2.*Browser passed/);
  });

  it('has no Browser tile or status without a browser check', () => {
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} />);
    expect(screen.getByRole('list', { name: 'Tally' }).textContent).not.toMatch(/Browser/);
    expect(criterionRow(0).textContent).not.toMatch(/Browser/);
  });

  it('a criterion that failed starts open, with the browser note and screenshots', async () => {
    const loadFile = vi.fn(async (a: string, f: string) => `blob:${a}/${f}`);
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="old" uiCheck={{ artifactId: 'ui1', content: uiContent() }} loadFile={loadFile} />);
    expect(within(criterionRow(0)).getByRole('button', { name: /Search needs both dates/ }).getAttribute('aria-expanded')).toBe('false');
    expect(criterionRow(0).textContent).toMatch(/✓ Browser/);
    const failing = criterionRow(1);
    expect(within(failing).getByRole('button', { name: /Reject asks for a reason/ }).getAttribute('aria-expanded')).toBe('true');
    expect(within(failing).getByRole('group', { name: 'Browser' }).textContent).toMatch(/Browser.*failed.*closes at once/);
    fireEvent.click(within(criterionRow(0)).getByRole('button', { name: /Search needs both dates/ }));
    expect((await screen.findByAltText('dates.png')).getAttribute('src')).toBe('blob:ui1/f1');
  });

  it('the browser banner is short, with the details behind a toggle', () => {
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']}
      headCommit="old" uiCheck={{ artifactId: 'ui1', content: uiContent({ summary: 'The modal closed without asking.' }) }} />);
    const banner = screen.getByRole('region', { name: 'Browser check' });
    expect(within(banner).getByText('Browser check: 1 of 2 UI criteria failed: Reject asks for a reason')).toBeTruthy();
    expect(banner.textContent).toMatch(/The modal closed without asking/);
    fireEvent.click(within(banner).getByRole('button', { name: 'Details' }));
    expect(banner.textContent).toMatch(/localhost:5055/);
    expect(banner.textContent).toMatch(/claude-in-chrome/);
    expect(banner.textContent).toMatch(/does not block the push/);
  });

  it('a check of an earlier commit is a neutral banner that says so, with no Send failures to Fix', () => {
    for (const head of ['new', null]) {
      render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']}
        headCommit={head} uiCheck={{ artifactId: 'ui1', content: uiContent() }} onSendFailuresToFix={vi.fn()} />);
      const banner = screen.getByRole('region', { name: 'Browser check' });
      expect(within(banner).getByText('Browser check of an earlier commit: 1 failed then. Not checked since the last change.')).toBeTruthy();
      expect(banner.className).toMatch(/border-ink-200/);
      expect(banner.className).not.toMatch(/rose/);
      expect(within(banner).queryByRole('button', { name: 'Send failures to Fix' })).toBeNull();
      expect(banner.textContent).not.toMatch(/Reject asks for a reason/);
      cleanup();
    }
    const passing = JSON.stringify({ ...JSON.parse(uiContent()), criteria: [{ criterion: 'Search needs both dates', status: 'passed', observed: 'ok', screenshots: [] }] });
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="new" uiCheck={{ artifactId: 'ui1', content: passing }} />);
    expect(screen.getByText('Browser check of an earlier commit: nothing failed then. Not checked since the last change.')).toBeTruthy();
  });

  it('a criterion the check carried over from the last round says so, with the reason (plan 48)', () => {
    const content = JSON.stringify({ ...JSON.parse(uiContent()), criteria: [
      { criterion: 'Search needs both dates', status: 'passed', carried: true, observed: 'Passed in round 1; useSearch.ts is untouched.', screenshots: [] },
      { criterion: 'Reject asks for a reason', status: 'passed', observed: 'asks now', screenshots: [] }] });
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="old" uiCheck={{ artifactId: 'ui1', content }} />);
    fireEvent.click(within(criterionRow(0)).getByRole('button', { name: /Search needs both dates/ }));
    fireEvent.click(within(criterionRow(1)).getByRole('button', { name: /Reject asks for a reason/ }));
    expect(within(criterionRow(0)).getByRole('group', { name: 'Browser' }).textContent).toMatch(/carried over.*useSearch\.ts is untouched/);
    expect(within(criterionRow(1)).getByRole('group', { name: 'Browser' }).textContent).not.toMatch(/carried over/);
  });

  it('names the app beside a criterion the check ran on one', () => {
    const content = JSON.stringify({ ...JSON.parse(uiContent()), criteria: [
      { criterion: 'Search needs both dates', app: 'admin', status: 'passed', observed: 'ok', screenshots: [] },
      { criterion: 'Reject asks for a reason', app: 'portal', status: 'failed', observed: 'closes at once', screenshots: [] }] });
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="old" uiCheck={{ artifactId: 'ui1', content }} />);
    const banner = screen.getByRole('region', { name: 'Browser check' });
    expect(within(banner).getByText('Browser check: 1 of 2 UI criteria failed: Reject asks for a reason (portal)')).toBeTruthy();
    expect(within(criterionRow(1)).getByRole('group', { name: 'Browser' }).textContent).toMatch(/Browser · portal/);
  });

  it('Send failures to Fix sends the failed criteria with what was seen, in one click', () => {
    const onSendFailuresToFix = vi.fn();
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']}
      headCommit="old" uiCheck={{ artifactId: 'ui1', content: uiContent() }} onSendFailuresToFix={onSendFailuresToFix} />);
    const banner = screen.getByRole('region', { name: 'Browser check' });
    fireEvent.click(within(banner).getByRole('button', { name: 'Send failures to Fix' }));
    expect(onSendFailuresToFix).toHaveBeenCalledTimes(1);
    const body = onSendFailuresToFix.mock.calls[0]![0] as string;
    expect(body).toContain('- Reject asks for a reason (seen: closes at once)');
    expect(body).not.toContain('Search needs both dates');
    expect(body).not.toContain('Uses the shared Alert');
  });

  it('no Send failures to Fix when nothing failed, or when the job cannot be sent back', () => {
    const passing = JSON.stringify({ ...JSON.parse(uiContent()), criteria: [{ criterion: 'Search needs both dates', status: 'passed', observed: 'ok', screenshots: [] }] });
    const { unmount } = render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']}
      headCommit="old" uiCheck={{ artifactId: 'ui1', content: passing }} onSendFailuresToFix={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Send failures to Fix' })).toBeNull();
    unmount();
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="old" uiCheck={{ artifactId: 'ui1', content: uiContent() }} />);
    expect(screen.queryByRole('button', { name: 'Send failures to Fix' })).toBeNull();
  });

  it('failures go to Fix when sendBackToFix is allowed, or after detaching an open UI check at the push gate', () => {
    const job = (over: Partial<JobState>) => ({ status: 'waiting', gate: 'push_gate', headCommit: 'abc', terminal: null, ...over }) as JobState;
    expect(failuresToFixRoute(job({}), ['sendBackToFix', 'decideGate'])).toBe('send');
    expect(failuresToFixRoute(job({ terminal: { by: 'alice', purpose: 'ui_check' } }), ['detach', 'message'])).toBe('detach_first');
    expect(failuresToFixRoute(job({ terminal: { by: 'alice', purpose: 'session' } }), ['detach', 'message'])).toBeNull();
    expect(failuresToFixRoute(job({ status: 'running', gate: null, terminal: null }), ['message'])).toBeNull();
    expect(failuresToFixRoute(job({ gate: 'plan', terminal: { by: 'alice', purpose: 'ui_check' } }), ['detach'])).toBeNull();
  });

  it('the banner says how many could not be checked', () => {
    const content = JSON.stringify({ ...JSON.parse(uiContent()), criteria: [
      { criterion: 'Search needs both dates', status: 'passed', observed: 'ok', screenshots: [] },
      { criterion: 'Reject asks for a reason', status: 'not_checked', observed: 'redirected', screenshots: [] }] });
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="old" uiCheck={{ artifactId: 'ui1', content }} />);
    const banner = screen.getByRole('region', { name: 'Browser check' });
    expect(within(banner).getByText('Browser check: 1 of 2 passed')).toBeTruthy();
    expect(banner.textContent).toMatch(/1 could not be checked/);
  });

  it('the banner names the environment and offers to check again on another one', () => {
    const onSwitchEnvironment = vi.fn();
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']}
      headCommit="old" uiCheck={{ artifactId: 'ui1', content: uiContent({ environment: 'UAT' }) }}
      environments={['UAT', 'Dev']} currentEnvironment="UAT" onSwitchEnvironment={onSwitchEnvironment} />);
    const banner = screen.getByRole('region', { name: 'Browser check' });
    expect(within(banner).getByText('UAT')).toBeTruthy();
    fireEvent.click(within(banner).getByRole('button', { name: 'Check again on Dev' }));
    expect(onSwitchEnvironment).toHaveBeenCalledWith('Dev');
  });

  it('offers no other environment when there is only the one checked', () => {
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']}
      headCommit="old" uiCheck={{ artifactId: 'ui1', content: uiContent({ environment: 'UAT' }) }}
      environments={['UAT']} currentEnvironment="UAT" onSwitchEnvironment={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Check again/ })).toBeNull();
  });

  it('shows the verification checks the runner ran, with their output on click, and says when only one is configured', () => {
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} />);
    const v = screen.getByRole('region', { name: 'Verification' });
    expect(v.textContent).toMatch(/Configured for this repo: lint/);
    expect(v.textContent).toMatch(/stronger proof/);
    fireEvent.click(within(v).getByRole('button', { name: /lint/ }));
    expect(within(v).getByText('All files pass linting.')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Plan steps' }).textContent).toMatch(/partial.*Reject modal.*no test/);
  });

  it('before implementation, criteria show no evidence yet', () => {
    render(<EvidenceView plan={plan} report={null} review={null} verification={null} verifyCommands={['lint', 'test']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getAllByText('not implemented yet')).toHaveLength(2);
    expect(screen.getByRole('region', { name: 'Verification' }).textContent).toMatch(/not run yet/);
  });
});

describe('browser screenshots on Evidence', () => {
  it('opening a criterion shows its screenshots under the browser\'s note; a click opens one large in a dialog', async () => {
    const loadFile = vi.fn(async (a: string, f: string) => `blob:${a}/${f}`);
    const content = uiContent({ criteria: [
      { criterion: 'Search needs both dates', status: 'passed', observed: 'disabled until both set', screenshots: [{ fileId: 'f1', name: 'dates.png' }, { fileId: 'f2', name: 'both.png' }] },
      { criterion: 'Reject asks for a reason', status: 'passed', observed: 'asks', screenshots: [] }] });
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="old" uiCheck={{ artifactId: 'ui1', content }} loadFile={loadFile} />);
    expect(screen.queryByAltText('dates.png')).toBeNull();
    fireEvent.click(within(criterionRow(0)).getByRole('button', { name: /Search needs both dates/ }));
    const browser = within(criterionRow(0)).getByRole('group', { name: 'Browser' });
    await waitFor(() => expect(within(browser).getAllByRole('img').map(i => i.getAttribute('alt'))).toEqual(['dates.png', 'both.png']));
    expect(browser.textContent!.indexOf('disabled until both set')).toBeGreaterThanOrEqual(0);
    fireEvent.click(within(browser).getByRole('button', { name: 'Open both.png' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('img')!.getAttribute('src')).toBe('blob:ui1/f2');
  });

  it('screenshots no criterion names show on the browser check banner', async () => {
    const loadFile = vi.fn(async (a: string, f: string) => `blob:${a}/${f}`);
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']}
      headCommit="old" uiCheck={{ artifactId: 'ui1', content: uiContent({ screenshots: [{ fileId: 'g1', name: 'overview.png' }] }) }} loadFile={loadFile} />);
    const banner = screen.getByRole('region', { name: 'Browser check' });
    expect((await within(banner).findByAltText('overview.png')).getAttribute('src')).toBe('blob:ui1/g1');
  });

  it('an old check whose criteria carry no screenshot list still reads', () => {
    const content = JSON.stringify({ source: 'operator', url: 'http://localhost:5055', commit: 'c', summary: '', checkedAt: '2026-11-24T10:00:00Z',
      criteria: [{ criterion: 'Search needs both dates', status: 'failed', observed: 'stays enabled' }] });
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="old" uiCheck={{ artifactId: 'ui1', content }} loadFile={vi.fn()} />);
    expect(within(criterionRow(0)).getByRole('group', { name: 'Browser' }).textContent).toMatch(/stays enabled/);
  });

  it('says which criteria a look in Chrome from the chat settled (plan 68)', () => {
    const content = JSON.stringify({ source: 'operator', url: 'http://localhost:5055', commit: 'c', summary: '', checkedAt: '2026-11-24T10:00:00Z',
      criteria: [{ criterion: 'Search needs both dates', status: 'failed', observed: 'Approve is not listed', fromLook: { questionId: 'q1', at: '2026-11-24T10:30:00Z' } }],
      updatedFrom: [{ questionId: 'q1', at: '2026-11-24T10:30:00Z' }] });
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="c" uiCheck={{ artifactId: 'ui1', content }} loadFile={vi.fn()} />);
    expect(within(criterionRow(0)).getByRole('group', { name: 'Browser' }).textContent).toMatch(/From a look in Chrome in the chat: Approve is not listed/);
  });

  it('says who skipped the browser check', () => {
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="new" skippedBy="alice" />);
    expect(screen.getByRole('note', { name: 'Browser check' }).textContent).toBe('Browser check skipped by alice');
    cleanup();
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} headCommit="new" />);
    expect(screen.queryByRole('note', { name: 'Browser check' })).toBeNull();
  });

  it('shows the tests the implementation added and ran, or why it added none, and the skills it set aside', () => {
    const withTests = JSON.stringify({ ...JSON.parse(report), tests: { added: ['src/a.test.ts', 'src/b.test.ts'], ran: ['npm test'] }, setAside: [{ skill: 'tdd-vertical-slices', why: 'no test setup' }] });
    render(<EvidenceView plan={plan} report={withTests} review={review} verification={verification} verifyCommands={['lint']} />);
    const tests = screen.getByRole('region', { name: 'Tests' });
    expect(tests.textContent).toContain('Added 2 · src/a.test.ts, src/b.test.ts');
    expect(tests.textContent).toContain('Ran npm test');
    expect(tests.textContent).toContain('Set aside tdd-vertical-slices: no test setup');
    cleanup();
    const none = JSON.stringify({ ...JSON.parse(report), tests: { added: [], ran: [], noneAddedBecause: 'Only a label changed.' } });
    render(<EvidenceView plan={plan} report={none} review={review} verification={verification} verifyCommands={['lint']} />);
    expect(screen.getByRole('region', { name: 'Tests' }).textContent).toContain('No test added: Only a label changed.');
    cleanup();
    render(<EvidenceView plan={plan} report={report} review={review} verification={verification} verifyCommands={['lint']} />);
    expect(screen.queryByRole('region', { name: 'Tests' })).toBeNull();
  });
});
