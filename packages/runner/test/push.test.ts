import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RepoProfileSchema, replay, type JobState } from '@runner-next/core';
import { runPush, replyToPrComments, LocalCodeHost, pullRequestBody, pullRequestTitle, type CodeHost } from '../src/push.js';
import { createWorktree, commitAll } from '../src/git.js';
import { sh, tempRepo, tempDir } from './gitutil.js';
import { upTo } from '../../core/test/fixtures.js';

async function setup() {
  const repo = tempRepo();
  const base = sh(repo, 'rev-parse', 'HEAD');
  const { path } = await createWorktree({ repoPath: repo, jobDir: tempDir('rn-job-'), baseCommit: base, branch: 'runner/abc-1-12345678' });
  writeFileSync(join(path, 'src/b.txt'), 'b\n');
  const { sha } = await commitAll(path, 'ABC-1: work in progress');
  const job: JobState = { ...replay(upTo(14)), baseCommit: base, headCommit: sha, branch: 'runner/abc-1-12345678' };
  const profile = RepoProfileSchema.parse({ path: repo, verify: [{ name: 't', command: 'true' }], defaultBase: 'main' });
  const host = {
    type: 'spy', verify: vi.fn(async () => {}), push: vi.fn(async () => {}), openPullRequest: vi.fn(async (a: { branch: string }) => ({ url: `local://${a.branch}` })),
    pullRequestState: vi.fn(async () => 'open' as const), updatePullRequest: vi.fn(async () => {}),
    pullRequestComments: vi.fn(async () => []), replyToPrComment: vi.fn(async () => {}),
    remoteHead: vi.fn(async (): Promise<string | null> => null),
  } satisfies CodeHost;
  return { repo, path, job, profile, host };
}

describe('runPush', () => {
  it('pushes and returns the PR url when head matches the approved commit', async () => {
    const { path, job, profile, host } = await setup();
    const r = await runPush({ host }, { worktree: path, job, profile, title: 'ABC-1: Add the b file', body: 'b' });
    expect(r).toEqual({ ok: true, prUrl: 'local://runner/abc-1-12345678' });
    expect(host.push).toHaveBeenCalledWith({ worktree: path, branch: 'runner/abc-1-12345678' });
    expect(host.openPullRequest).toHaveBeenCalledWith(expect.objectContaining({ branch: 'runner/abc-1-12345678', base: 'main', title: 'ABC-1: Add the b file' }));
  });

  it('the pull request targets the branch the job started from', async () => {
    const { path, job, profile, host } = await setup();
    await runPush({ host }, { worktree: path, job: { ...job, baseBranch: 'release/29' }, profile, title: 't', body: 'b' });
    expect(host.openPullRequest).toHaveBeenCalledWith(expect.objectContaining({ base: 'release/29' }));
  });

  it('a follow-up round pushes to the same branch and updates the existing pull request\'s description; it never opens a second one', async () => {
    const { path, job, profile, host } = await setup();
    const followed = { ...job, prUrl: 'https://github.com/acme/api/pull/7', followUps: [{ round: 2, body: 'Rename the button', by: 'u1' }] };
    const r = await runPush({ host }, { worktree: path, job: followed, profile, title: 't', body: 'the new body' });
    expect(r).toEqual({ ok: true, prUrl: 'https://github.com/acme/api/pull/7' });
    expect(host.push).toHaveBeenCalledWith({ worktree: path, branch: 'runner/abc-1-12345678' });
    expect(host.openPullRequest).not.toHaveBeenCalled();
    expect(host.updatePullRequest).toHaveBeenCalledWith({ url: 'https://github.com/acme/api/pull/7', body: 'the new body' });
  });

  it('the local code host returns a local:// url and pushes nothing', async () => {
    const { path, job, profile } = await setup();
    expect(await runPush({ host: new LocalCodeHost() }, { worktree: path, job, profile, title: 't', body: 'b' })).toEqual({ ok: true, prUrl: 'local://runner/abc-1-12345678' });
  });

  it('a remote branch the job\'s commit already contains is pushed to', async () => {
    const { repo, path, job, profile, host } = await setup();
    host.remoteHead.mockResolvedValue(sh(repo, 'rev-parse', 'HEAD'));
    expect(await runPush({ host }, { worktree: path, job, profile, title: 't', body: 'b' })).toMatchObject({ ok: true });
    expect(host.push).toHaveBeenCalled();
  });

  it('refuses with branch_moved, naming the remote head, when the pull request branch has commits the job does not, and does not push', async () => {
    const { repo, path, job, profile, host } = await setup();
    writeFileSync(join(repo, 'src/elsewhere.txt'), 'x\n');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'from elsewhere');
    const elsewhere = sh(repo, 'rev-parse', 'HEAD');
    host.remoteHead.mockResolvedValue(elsewhere);
    const r = await runPush({ host }, { worktree: path, job, profile, title: 't', body: 'b' });
    expect(r).toEqual({ ok: false, reason: 'branch_moved', detail: elsewhere });
    expect(host.push).not.toHaveBeenCalled();
  });

  it('refuses with head_moved when a commit was added after approval, and does not call push', async () => {
    const { path, job, profile, host } = await setup();
    writeFileSync(join(path, 'src/c.txt'), 'c\n');
    await commitAll(path, 'sneaky');
    const r = await runPush({ host }, { worktree: path, job, profile, title: 't', body: 'b' });
    expect(r).toMatchObject({ ok: false, reason: 'head_moved' });
    expect(host.push).not.toHaveBeenCalled();
  });

  it('refuses with dirty_worktree when there are uncommitted changes', async () => {
    const { path, job, profile, host } = await setup();
    writeFileSync(join(path, 'src/b.txt'), 'changed after approval\n');
    expect(await runPush({ host }, { worktree: path, job, profile, title: 't', body: 'b' })).toMatchObject({ ok: false, reason: 'dirty_worktree' });
    expect(host.push).not.toHaveBeenCalled();
  });

  it('refuses with forbidden_paths', async () => {
    const { path, job, profile, host } = await setup();
    mkdirSync(join(path, '.codex'));
    writeFileSync(join(path, '.codex/config.toml'), 'x');
    const { sha } = await commitAll(path, 'with forbidden');
    const r = await runPush({ host }, { worktree: path, job: { ...job, headCommit: sha }, profile, title: 't', body: 'b' });
    expect(r).toMatchObject({ ok: false, reason: 'forbidden_paths', detail: expect.stringContaining('.codex/config.toml') });
    expect(host.push).not.toHaveBeenCalled();
  });

  it('maps a host push error to push_failed with the redacted message', async () => {
    const { path, job, profile, host } = await setup();
    host.push.mockRejectedValueOnce(new Error('remote rejected https://bob:hunter2@dev.azure.com/org/repo'));
    const r = await runPush({ host }, { worktree: path, job, profile, title: 't', body: 'b' });
    expect(r).toMatchObject({ ok: false, reason: 'push_failed' });
    expect((r as { detail: string }).detail).not.toContain('hunter2');
    expect(host.openPullRequest).not.toHaveBeenCalled();
  });

  const ticket = JSON.stringify({ key: 'ABC-9495', url: 'https://jira.example/browse/ABC-9495', summary: 'Settings page responsive, part 2' });
  const planOf = (over: object = {}) => JSON.stringify({
    summary: 'Make the admin reports work on small screens.\nLayout classes only.\n\nThe tables scroll inside their card.\n\nPage map:\n- Usage Monitoring',
    steps: [
      { title: 'Add the responsive table wrapper', detail: '', files: ['src/a.tsx', 'src/b.tsx', 'src/c.css'] },
      { title: 'Use it on the reports page', detail: '', files: ['src/reports.tsx'] },
      { title: 'Note the change', detail: '', files: [] }],
    acceptanceCriteria: ['No page scroll', 'Buttons fit', 'Uses shared components', 'Dates keep their format'], ...over });
  const plan = planOf();
  const review = JSON.stringify({ verdict: 'approve', findings: [], acceptance: [
    { criterion: 'No page scroll', status: 'not_checked', note: '' }, { criterion: 'Buttons fit', status: 'met', note: '' },
    { criterion: 'Uses shared components', status: 'met', note: '' }, { criterion: 'Dates keep their format', status: 'not_met', note: '' }] });
  const verification = JSON.stringify({ checks: [
    { name: 'lint', exitCode: 0, durationMs: 72_400 }, { name: 'types', exitCode: 0, durationMs: 9_000 }, { name: 'test', exitCode: 1, durationMs: 31_000 },
    { name: 'build', exitCode: 0, durationMs: 4_200 }, { name: 'setup_restored', exitCode: 0, durationMs: 0 }] });
  const passed = (over: object = {}) => JSON.stringify({ commit: 'head', url: 'http://localhost:5055/en', source: 'standard-ui', environment: 'UAT', checkedAt: '2026-11-25T14:32:10.000Z', criteria: [
    { criterion: 'No page scroll', status: 'passed', observed: '' }, { criterion: 'Buttons fit', status: 'failed', observed: '' }, { criterion: 'Uses shared components', status: 'code_level', observed: '' }], ...over });
  const parts = { ticketKey: 'ABC-9495', ticket, jobId: '59b62a4d-bca2', plan, review, verification, uiCheck: passed(), headCommit: 'head' };

  it('the PR title is the ticket key and the Jira summary', () => {
    expect(pullRequestTitle('ABC-9495', ticket)).toBe('ABC-9495: Settings page responsive, part 2');
    expect(pullRequestTitle('ABC-9495', JSON.stringify({ summary: 'x'.repeat(200) }))).toHaveLength(120);
  });

  it('follows the repo\'s title format, as some PR gates want "ABC-1 summary" and others "[ABC-1] summary"', () => {
    const t = JSON.stringify({ summary: 'Reject an order with an expired coupon' });
    expect(pullRequestTitle('ABC-3625', t, '{key} {summary}')).toBe('ABC-3625 Reject an order with an expired coupon');
    expect(pullRequestTitle('ABC-3625', t, '[{key}] {summary}')).toBe('[ABC-3625] Reject an order with an expired coupon');
  });

  it('without a Jira summary the title takes the plan summary\'s first sentence, never the key alone', () => {
    expect(pullRequestTitle('ABC-9495', null, '[{key}] {summary}', plan)).toBe('[ABC-9495] Make the admin reports work on small screens');
    expect(pullRequestTitle('ABC-9495', JSON.stringify({ key: 'ABC-9495' }), '{key}: {summary}', planOf({ summary: 'Revised with the operator\'s rulings:\n- one' })))
      .toBe('ABC-9495: Revised with the operator\'s rulings');
    const long = pullRequestTitle('ABC-9495', null, '{key}: {summary}', planOf({ summary: 'word '.repeat(60) }));
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long).toMatch(/^ABC-9495: word word/);
    expect(pullRequestTitle('ABC-9495', null)).toBe('ABC-9495');
  });

  it('the PR body is the Jira link, summary, steps, criteria, checks, browser check and footer, in that order', () => {
    expect(pullRequestBody(parts)).toBe([
      '[ABC-9495](https://jira.example/browse/ABC-9495): Settings page responsive, part 2',
      '',
      '## Summary',
      '',
      'Make the admin reports work on small screens.\nLayout classes only.',
      '',
      'The tables scroll inside their card.',
      '',
      '## What changed',
      '',
      '- Add the responsive table wrapper — 3 files',
      '- Use it on the reports page — 1 file',
      '- Note the change',
      '',
      '## Acceptance criteria',
      '',
      '- ✓ No page scroll',
      '- ✗ Buttons fit',
      '- ✓ Uses shared components',
      '- ✗ Dates keep their format',
      '',
      '## Checks',
      '',
      '- `lint`: passed in 1m 12s',
      '- `types`: passed in 9s',
      '- `test`: failed (exit code 1) in 31s',
      '- `build`: passed in 4s',
      '',
      '## Browser check',
      '',
      '1 of 2 criteria passed on UAT, 2026-11-25 14:32 UTC.',
      '',
      'Runner Next job 59b62a4d-bca2',
    ].join('\n'));
  });

  it('a criterion neither the review nor the browser checked is marked not checked', () => {
    const r = JSON.stringify({ verdict: 'approve', findings: [], acceptance: [{ criterion: 'Buttons fit', status: 'not_checked', note: '' }] });
    const body = pullRequestBody({ ...parts, review: r, uiCheck: null });
    expect(body).toContain('- – No page scroll\n- – Buttons fit\n- – Uses shared components\n- – Dates keep their format');
  });

  it('leaves out the parts it has nothing for', () => {
    const body = pullRequestBody({ ticketKey: 'ABC-1', ticket: null, jobId: 'j1', plan: null, verification: null, uiCheck: null, headCommit: 'head' });
    expect(body).toBe('Ticket: ABC-1\n\nRunner Next job j1');
    const noCriteria = pullRequestBody({ ...parts, plan: planOf({ acceptanceCriteria: [] }), review: null });
    expect(noCriteria).not.toContain('Acceptance criteria');
    expect(noCriteria).toContain('## What changed');
  });

  it('leaves out a browser check of an earlier commit, and its criteria results', () => {
    const body = pullRequestBody({ ...parts, uiCheck: passed({ commit: 'old1234567' }) });
    expect(body).toContain('## Browser check\n\nLeft out: the browser check was of an earlier commit (old1234), not the pushed one.\n');
    expect(body).not.toMatch(/criteria passed/);
    expect(pullRequestBody({ ...parts, uiCheck: null })).not.toContain('Browser check');
    expect(body).toContain('- – No page scroll\n- ✓ Buttons fit');
  });

  it('shows the checked address only when a reviewer can open it', () => {
    expect(pullRequestBody({ ...parts, uiCheck: passed({ url: 'https://uat.example.com/en' }) })).toContain('1 of 2 criteria passed on UAT (https://uat.example.com/en), 2026-11-25 14:32 UTC.');
  });

  it('a follow-up round appends a section per round, with the footer kept under the Azure DevOps limit', () => {
    const body = pullRequestBody({ ...parts, followUps: [{ round: 2, body: 'Rename the button to Save' }, { round: 3, body: 'x'.repeat(4000) }] });
    expect(body).toContain('## Follow-up 2\n\nRename the button to Save');
    expect(body).toContain('## Follow-up 3');
    expect(body.indexOf('## Follow-up 2')).toBeGreaterThan(body.indexOf('## Browser check'));
    expect(body.length).toBeLessThanOrEqual(3800);
    expect(body.endsWith('Runner Next job 59b62a4d-bca2')).toBe(true);
  });

  const many = (n: number, label: string) => Array.from({ length: n }, (_, i) => `${label} ${i + 1}: ${'detail '.repeat(12)}`.trim());

  it('over the limit, cuts the acceptance criteria first, saying how many more there are', () => {
    const body = pullRequestBody({ ...parts, review: null, plan: planOf({ acceptanceCriteria: many(60, 'Criterion') }) });
    expect(body.length).toBeLessThanOrEqual(3800);
    expect(body).toMatch(/- and \d+ more\n/);
    expect(body).toContain('- Use it on the reports page — 1 file');
    expect(body).toContain('The tables scroll inside their card.');
    expect(body).toContain('## Checks');
    expect(body.endsWith('Runner Next job 59b62a4d-bca2')).toBe(true);
  });

  it('then the steps, then the summary down to its first paragraph', () => {
    const steps = many(60, 'Step').map(title => ({ title, detail: '', files: ['a'] }));
    const summary = `${'first '.repeat(150)}\n\n${'second '.repeat(150)}`;
    const body = pullRequestBody({ ...parts, review: null, plan: planOf({ acceptanceCriteria: many(60, 'Criterion'), steps, summary }) });
    expect(body.length).toBeLessThanOrEqual(3800);
    expect(body).not.toContain('Criterion 2:');
    expect(body).toContain('## What changed');
    expect(body).toMatch(/- and \d+ more\n/);
    expect(body).toContain('## Checks');
    const followUps = [2, 3, 4, 5].map(round => ({ round, body: 'more words '.repeat(400) }));
    const twoParagraphs = `${'first '.repeat(100)}\n\n${'second '.repeat(100)}`;
    const longer = pullRequestBody({ ...parts, review: null, followUps, plan: planOf({ acceptanceCriteria: many(60, 'Criterion'), steps, summary: twoParagraphs }) });
    expect(longer.length).toBeLessThanOrEqual(3800);
    expect(longer).toContain('first first');
    expect(longer).not.toContain('second');
    expect(longer).toContain('## Follow-up 5');
    expect(longer.endsWith('Runner Next job 59b62a4d-bca2')).toBe(true);
  });

  it('stays under the Azure DevOps limit with a long summary', () => {
    const body = pullRequestBody({ ...parts, plan: planOf({ summary: 'word '.repeat(2000) }) });
    expect(body.length).toBeLessThanOrEqual(3800);
    expect(body).toContain('## Checks');
    expect(body.endsWith('Runner Next job 59b62a4d-bca2')).toBe(true);
  });
});

describe('replyToPrComments', () => {
  const comment = (id: string) => ({ id, author: 'Rania', body: `Comment ${id}`, replies: [], resolved: false, createdAt: '2026-01-01T00:00:00Z' });
  const job = (o: Partial<JobState['prCommentRounds'][number]> = {}): JobState => ({
    ...replay(upTo(14)), prUrl: 'https://github.com/acme/api/pull/7', headCommit: 'abcdef1234',
    followUps: [{ round: 2, body: '', by: 'op' }],
    prCommentRounds: [{ round: 2, comments: [comment('r1'), comment('i2')], reply: true, replies: null,
      answers: [{ id: 'r1', outcome: 'addressed', note: 'done' }, { id: 'i2', outcome: 'not_changed', note: 'already there' }], ...o }],
  });
  const host = () => ({ replyToPrComment: vi.fn(async () => {}) }) as unknown as CodeHost & { replyToPrComment: ReturnType<typeof vi.fn> };

  it('replies in each thread with the answer and the pushed commit; addressed ones are resolved', async () => {
    const h = host();
    expect(await replyToPrComments(h, job())).toEqual({ round: 2, replies: [{ id: 'r1', ok: true }, { id: 'i2', ok: true }] });
    expect(h.replyToPrComment.mock.calls.map(c => c[0])).toEqual([
      { url: 'https://github.com/acme/api/pull/7', id: 'r1', body: 'Fixed in abcdef1: done', resolve: true, quote: 'Comment r1' },
      { url: 'https://github.com/acme/api/pull/7', id: 'i2', body: 'Not changed: already there', resolve: false, quote: 'Comment i2' },
    ]);
  });

  it('nothing with replies off, once replied, or for a round that sent no comments', async () => {
    const h = host();
    expect(await replyToPrComments(h, job({ reply: false }))).toBeNull();
    expect(await replyToPrComments(h, job({ replies: [] }))).toBeNull();
    expect(await replyToPrComments(h, { ...job(), followUps: [...job().followUps, { round: 3, body: 'more', by: 'op' }] })).toBeNull();
    expect(h.replyToPrComment).not.toHaveBeenCalled();
  });

  it('a failed reply is recorded with the reason and the others still go', async () => {
    const h = host();
    h.replyToPrComment.mockRejectedValueOnce(new Error('api_error: GitHub reply failed (500)'));
    expect((await replyToPrComments(h, job()))!.replies).toEqual([{ id: 'r1', ok: false, detail: 'api_error: GitHub reply failed (500)' }, { id: 'i2', ok: true }]);
  });
});
