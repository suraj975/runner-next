import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RepoProfileSchema } from '@runner-next/core';
import { run } from '../src/exec.js';
import { runVerification, fingerprint, checkDidNotStart, notStartedDetail, trustedInputs, verifiedCommitDrift, checkItem, verificationSummary, verificationContext, type CheckStep, type VerificationResult } from '../src/verify.js';
import { dirLink, sh, tempRepo, tempDir } from './gitutil.js';

function setup(verify: Array<{ name: string; command: string }>, setupCmds: string[] = [], over: Record<string, unknown> = {}, runImpl: typeof run = run) {
  const repo = tempRepo();
  const base = sh(repo, 'rev-parse', 'HEAD');
  const profile = RepoProfileSchema.parse({ path: repo, verify, setup: setupCmds, ...over });
  const spy = vi.fn(runImpl);
  const go = (lastSetup: string | null = null) => runVerification({ run: spy }, { worktree: repo, jobDir: tempDir('rn-job-'), baseCommit: base, profile, ticketKey: 'ABC-1', lastSetup });
  return { repo, base, profile, spy, go };
}

const failing = (name: string, outputTail: string): VerificationResult => ({
  status: 'fail', headCommit: 'h', changedFiles: [], trustedInputs: [], failure: 'check_failed',
  checks: [{ name: 'build', exitCode: 0, durationMs: 1, timedOut: false, outputTail: 'ok' }, { name, exitCode: 1, durationMs: 1, timedOut: false, outputTail }],
});

describe('verification evidence for the agent', () => {
  it('identifies a failed attempt when the job stopped without a verified head', () => {
    const result = failing('tests', '  Failed Example.Tests.Bad(input: "private") [5 ms]\nFailed! - Failed: 1, Passed: 2, Skipped: 0, Total: 3');
    const summary = verificationContext(result, null, true);
    expect(summary).toContain('last attempt, current work unverified');
    expect(summary).toContain('Failed Example.Tests.Bad');
    expect(summary).not.toContain('private');
    expect(verificationContext({ ...result, checks: [], failure: 'no_changes' }, null, true)).toContain('No checks ran');
  });

  it('does not turn partial, inconsistent or unknown test output into full test counts', () => {
    const last = 'Failed! - Failed: 1, Passed: 2, Skipped: 0, Total: 3';
    for (const output of ['x'.repeat(200 * 1024) + '\n' + last, last.replace('Total: 3', 'Total: 4'), '2 passed']) {
      const summary = verificationContext(failing('tests', output), 'h');
      expect(summary).toContain('tests: failed');
      expect(summary).not.toContain('2 passed');
    }
  });
});

it.runIf(process.platform === 'win32')('explains Windows path limits and locked .NET builds in the chat', () => {
  expect(verificationSummary(failing('setup', 'Path: tests/obj/Debug/ exceeds the OS max path limit.'))).toContain('shorter');
  expect(verificationSummary(failing('build', 'error MSB3027: file is locked by Api'))).toContain('Stop the preview');
  expect(verificationSummary(failing('build', 'error CS0103: unresolved name'))).not.toContain('Stop the preview');
});

describe('runVerification', () => {
  it('passes when every verify command exits 0 and returns the committed head', async () => {
    const { repo, base, go } = setup([{ name: 'exists', command: 'test -f src/b.txt' }, { name: 'echo', command: 'echo fine' }]);
    writeFileSync(join(repo, 'src/b.txt'), 'b\n');
    const { result } = await go();
    expect(result.status).toBe('pass');
    expect(result.failure).toBeNull();
    expect(result.changedFiles).toEqual(['src/b.txt']);
    expect(result.headCommit).toBe(sh(repo, 'rev-parse', 'HEAD'));
    expect(result.headCommit).not.toBe(base);
    expect(sh(repo, 'log', '-1', '--format=%s')).toBe('ABC-1: work in progress');
    expect(result.checks.map(c => [c.name, c.exitCode])).toEqual([['exists', 0], ['echo', 0]]);
    expect(fingerprint(result)).toBeNull();
  });

  it('setup and checks see the env they are given, as a private feed reads its token from it', async () => {
    const { repo, base, profile } = setup([{ name: 'base', command: 'test -n "$RUNNER_BASE_COMMIT"' }], ['test "$AZURE_DEVOPS_EXT_PAT" = saved-pat']);
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await runVerification({ run }, { worktree: repo, jobDir: tempDir('rn-job-'), baseCommit: base, profile, ticketKey: 'ABC-1', lastSetup: null, env: { AZURE_DEVOPS_EXT_PAT: 'saved-pat' } });
    expect(result).toMatchObject({ status: 'pass', failure: null });
  });

  it('a check can limit itself to the changed files through RUNNER_BASE_COMMIT', async () => {
    const { repo, go } = setup([{ name: 'changed', command: 'test "$(git diff --name-only "$RUNNER_BASE_COMMIT")" = src/b.txt' }]);
    writeFileSync(join(repo, 'src/b.txt'), 'b\n');
    const { result } = await go();
    expect(result.checks.map(c => [c.name, c.exitCode])).toEqual([['changed', 0]]);
  });

  it('fails with no_changes on a clean worktree', async () => {
    const { go, spy } = setup([{ name: 't', command: 'true' }]);
    const { result } = await go();
    expect(result).toMatchObject({ status: 'fail', failure: 'no_changes' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('fails with forbidden_paths when .claude/settings.json changed, before running any command', async () => {
    const { repo, go, spy } = setup([{ name: 't', command: 'true' }], ['echo setup']);
    mkdirSync(join(repo, '.claude'));
    writeFileSync(join(repo, '.claude/settings.json'), '{}');
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await go();
    expect(result).toMatchObject({ status: 'fail', failure: 'forbidden_paths' });
    expect(result.checks).toEqual([expect.objectContaining({ name: 'forbidden_paths', outputTail: '.claude/settings.json' })]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('fails with dependencies_outside_worktree when node_modules links outside the worktree, before setup runs', async () => {
    const { repo, go, spy } = setup([{ name: 't', command: 'true' }], ['echo installing']);
    const outside = realpathSync(tempDir('rn-checkout-'));
    dirLink(outside, join(repo, 'node_modules'));
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result, setupRan } = await go();
    expect(result).toMatchObject({ status: 'fail', failure: 'dependencies_outside_worktree' });
    expect(result.checks).toEqual([expect.objectContaining({ name: 'dependencies_outside_worktree', exitCode: 1, outputTail: expect.stringContaining(`node_modules -> ${outside}`) })]);
    expect(setupRan).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('fails when a configured dependency folder holds a link at its top level that points outside', async () => {
    const { repo, go } = setup([{ name: 't', command: 'true' }], [], { dependencyDirs: { paths: ['web/node_modules'] } });
    const outside = realpathSync(tempDir('rn-checkout-'));
    mkdirSync(join(repo, 'web/node_modules'), { recursive: true });
    dirLink(outside, join(repo, 'web/node_modules/react'));
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await go();
    expect(result.failure).toBe('dependencies_outside_worktree');
    expect(result.checks[0]!.outputTail).toContain(`${join('web/node_modules/react')} -> ${outside}`);
  });

  it('links that stay inside the worktree pass, as pnpm makes them', async () => {
    const { repo, go } = setup([{ name: 't', command: 'true' }]);
    mkdirSync(join(repo, 'node_modules/.pnpm/react@19/node_modules/react'), { recursive: true });
    dirLink('.pnpm/react@19/node_modules/react', join(repo, 'node_modules/react'));
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await go();
    expect(result.status).toBe('pass');
  });

  it('the link the runner made itself in symlink mode is allowed', async () => {
    const checkout = realpathSync(tempDir('rn-checkout-'));
    mkdirSync(join(checkout, 'node_modules'));
    const { repo, go } = setup([{ name: 't', command: 'true' }], [], { path: checkout, dependencyDirs: { paths: ['node_modules'], mode: 'symlink' } });
    dirLink(join(checkout, 'node_modules'), join(repo, 'node_modules'));
    writeFileSync(join(repo, '.gitignore'), '/node_modules\n');
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await go();
    expect(result.status).toBe('pass');
  });

  it('stops at the first failing command', async () => {
    const { repo, go } = setup([{ name: 'one', command: 'true' }, { name: 'two', command: 'echo broken; exit 2' }, { name: 'three', command: 'true' }]);
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await go();
    expect(result).toMatchObject({ status: 'fail', failure: 'check_failed' });
    expect(result.checks.map(c => c.name)).toEqual(['one', 'two']);
    expect(result.checks[1]).toMatchObject({ exitCode: 2, outputTail: expect.stringContaining('broken') });
    expect(fingerprint(result)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a check whose program is missing fails as check_not_started, with a line saying what is missing', async () => {
    const { repo, go } = setup([{ name: 'test', command: 'no-such-program-rn --run' }]);
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await go();
    expect(result).toMatchObject({ status: 'fail', failure: 'check_not_started' });
    expect(result.checks[0]!.exitCode).toBe(127);
    expect(notStartedDetail(result)).toMatch(/^The test check could not start on this runner, so no fix round was started\..*no-such-program-rn/);
  });

  it('a wrapper whose own shell could not start fails as check_not_started, as on Windows without /bin/sh', async () => {
    const { repo, go } = setup([{ name: 'test', command: 'echo "could not start: spawn /bin/sh ENOENT" >&2; exit 127' }]);
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await go();
    expect(result.failure).toBe('check_not_started');
    expect(notStartedDetail(result)).toContain('(could not start: spawn /bin/sh ENOENT)');
  });

  it('a failing test that only mentions a spawn error, or a script that is not executable, is still check_failed', async () => {
    const { repo, go } = setup([{ name: 'test', command: 'echo " FAIL  src/git.test.ts"; echo "Error: spawn git ENOENT"; exit 1' }]);
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    expect((await go()).result.failure).toBe('check_failed');
    expect(checkDidNotStart({ exitCode: 126, timedOut: false, outputTail: 'sh: ./scripts/check.sh: Permission denied' })).toBe(false);
  });

  it('a check the runner cannot start at all fails as check_not_started instead of throwing', async () => {
    const { repo, go } = setup([{ name: 'build', command: 'true' }], [], {}, () => Promise.reject(new Error('spawn C:\\Git\\bin\\bash.exe ENOENT')));
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await go();
    expect(result).toMatchObject({ status: 'fail', failure: 'check_not_started' });
    expect(result.checks[0]).toMatchObject({ name: 'build', exitCode: 127, outputTail: 'could not start: spawn C:\\Git\\bin\\bash.exe ENOENT' });
  });

  it('an ordinary failing test is still check_failed', () => {
    expect(checkDidNotStart({ exitCode: 1, timedOut: false, outputTail: 'Failed!  - Failed: 3, Passed: 10' })).toBe(false);
    expect(checkDidNotStart({ exitCode: 127, timedOut: true, outputTail: '' })).toBe(false);
  });

  it('runs setup again only when the package files changed since it last ran', async () => {
    const { repo, go, spy } = setup([{ name: 't', command: 'true' }], ['echo installing']);
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const first = await go(null);
    expect(first.setupRan).toBe(true);
    expect(first.setupHash).toMatch(/^[0-9a-f]{64}$/);
    expect(spy.mock.calls.map(c => c[0])).toEqual(['echo installing', 'true']);
    spy.mockClear();
    writeFileSync(join(repo, 'src/c.txt'), 'c');
    const same = await go(first.setupHash);
    expect(same.setupRan).toBe(false);
    expect(same.setupHash).toBe(first.setupHash);
    expect(spy.mock.calls.map(c => c[0])).toEqual(['true']);
    spy.mockClear();
    writeFileSync(join(repo, 'package.json'), '{"dependencies":{"kit":"2.3.0"}}');
    const changed = await go(first.setupHash);
    expect(changed.setupRan).toBe(true);
    expect(changed.setupHash).not.toBe(first.setupHash);
    spy.mockClear();
    writeFileSync(join(repo, 'src/d.txt'), 'd');
    expect((await go('2026-12-01T10:00:00.000Z')).setupRan).toBe(true);
  });

  it('runs setup again when the profile\'s setup commands change, though no package file did', async () => {
    const first = setup([{ name: 't', command: 'true' }], ['echo one']);
    writeFileSync(join(first.repo, 'src/b.txt'), 'b');
    const done = await first.go(null);
    const { result, setupRan } = await runVerification({ run: first.spy }, {
      worktree: first.repo, jobDir: tempDir('rn-job-'), baseCommit: first.base, ticketKey: 'ABC-1', lastSetup: done.setupHash,
      profile: { ...first.profile, setup: ['echo one', 'echo two'] },
    });
    expect(result.status).toBe('pass');
    expect(setupRan).toBe(true);
  });

  it('a failing setup command is a failing check named setup', async () => {
    const { repo, go } = setup([{ name: 't', command: 'true' }], ['echo nope; exit 1']);
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await go();
    expect(result).toMatchObject({ status: 'fail', failure: 'check_failed' });
    expect(result.checks.at(-1)).toMatchObject({ name: 'setup', exitCode: 1 });
  });

  it('fingerprint is stable across different durations, timestamps and temp paths', () => {
    const a = failing('test', 'FAIL src/a.test.ts (2.31 s)\n  at /tmp/rn-job-abc/worktree/src/a.ts:3\n2026-01-01T10:00:00.123Z expected 3 got 4 in 120ms sha 3f2a9c1d');
    const b = failing('test', 'FAIL src/a.test.ts (9.02 s)\n  at /private/var/folders/x/worktree/src/a.ts:3\n2026-03-04T11:22:33Z expected 3 got 4 in 7ms sha 77aa00bbcc');
    expect(fingerprint(a)).toBe(fingerprint(b));
  });

  it('fingerprint differs when a different test fails', () => {
    expect(fingerprint(failing('test', 'FAIL a.test.ts expected 3'))).not.toBe(fingerprint(failing('test', 'FAIL b.test.ts expected 3')));
    expect(fingerprint(failing('test', 'x'))).not.toBe(fingerprint(failing('lint', 'x')));
  });

  it('output over the cap keeps the tail', async () => {
    const { repo, go } = setup([{ name: 'noisy', command: 'seq 1 100000; echo FINAL-LINE; exit 1' }]);
    writeFileSync(join(repo, 'src/b.txt'), 'b');
    const { result } = await go();
    const tail = result.checks[0]!.outputTail;
    expect(Buffer.byteLength(tail)).toBeLessThanOrEqual(200 * 1024);
    expect(tail.trimEnd().endsWith('FINAL-LINE')).toBe(true);
    expect(tail).not.toContain('\n1\n2\n3\n');
  });
});

describe('trustedInputs', () => {
  it('counts CI workflow files, profile trusted paths and package.json scripts edits, not dependency edits', async () => {
    const pkg = (scripts: Record<string, string>, deps: Record<string, string>) => JSON.stringify({ name: 'x', scripts, dependencies: deps }, null, 2);
    const repo = tempRepo({ 'package.json': pkg({ test: 'vitest' }, { a: '1' }), 'web/package.json': pkg({ build: 'vite' }, {}), 'tools/check.sh': 'true\n', 'src/a.txt': 'a\n' });
    const base = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'package.json'), pkg({ test: 'vitest' }, { a: '2' }));
    writeFileSync(join(repo, 'web/package.json'), pkg({ build: 'true' }, {}));
    mkdirSync(join(repo, '.github/workflows'), { recursive: true });
    writeFileSync(join(repo, '.github/workflows/ci.yml'), 'on: push\n');
    writeFileSync(join(repo, 'tools/check.sh'), 'exit 0\n');
    writeFileSync(join(repo, 'src/a.txt'), 'b\n');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-qm', 'w');
    const changed = sh(repo, 'diff', '--name-only', base, 'HEAD').split('\n');
    expect(await trustedInputs(repo, base, changed, ['tools/'])).toEqual(['.github/workflows/ci.yml', 'tools/check.sh', 'web/package.json']);
  });

  it('a new package.json with scripts counts', async () => {
    const repo = tempRepo();
    const base = sh(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'true' } }));
    expect(await trustedInputs(repo, base, ['package.json'], [])).toEqual(['package.json']);
  });

  it('a passing verification reports the trusted inputs it saw', async () => {
    const { repo, go } = setup([{ name: 't', command: 'true' }]);
    mkdirSync(join(repo, '.github/workflows'), { recursive: true });
    writeFileSync(join(repo, '.github/workflows/ci.yml'), 'on: push\n');
    const { result } = await go();
    expect(result).toMatchObject({ status: 'pass', trustedInputs: ['.github/workflows/ci.yml'] });
  });
});

describe('verification leaves the verified commit clean', () => {
  it('fails when a check leaves files that are not ignored, so the verified commit is the worktree', async () => {
    const { repo, go } = setup([{ name: 'build', command: 'date > build-stamp.txt' }]);
    writeFileSync(join(repo, 'src/b.txt'), 'b\n');
    const { result } = await go();
    expect(result).toMatchObject({ status: 'fail', failure: 'checks_modified_worktree' });
    expect(result.checks.at(-1)).toMatchObject({ name: 'worktree_clean', exitCode: 1, outputTail: expect.stringContaining('build-stamp.txt') });
  });
});

describe('verifiedCommitDrift', () => {
  it('is null for a clean worktree at the verified commit and names the drift otherwise', async () => {
    const repo = tempRepo();
    const head = sh(repo, 'rev-parse', 'HEAD');
    expect(await verifiedCommitDrift(repo, head)).toBeNull();
    writeFileSync(join(repo, 'src/a.txt'), 'changed\n');
    expect(await verifiedCommitDrift(repo, head)).toMatchObject({ headCommit: head, detail: expect.stringContaining('src/a.txt') });
    sh(repo, 'commit', '-qam', 'operator edit');
    expect(await verifiedCommitDrift(repo, head)).toMatchObject({ headCommit: sh(repo, 'rev-parse', 'HEAD'), detail: expect.stringContaining('HEAD moved') });
  });
});

describe('setup never changes the job', () => {
  it('commits the agent\'s work before setup and restores tracked files setup changed', async () => {
    const repo = tempRepo({ 'src/a.txt': 'a\n', '.claude/source.yaml': 'synced_at: old\n' });
    const base = sh(repo, 'rev-parse', 'HEAD');
    const profile = RepoProfileSchema.parse({ path: repo, verify: [{ name: 't', command: 'test -f src/b.txt' }], setup: ['echo "synced_at: new" > .claude/source.yaml'] });
    writeFileSync(join(repo, 'src/b.txt'), 'b\n');
    const { result } = await runVerification({ run }, { worktree: repo, jobDir: tempDir('rn-job-'), baseCommit: base, profile, ticketKey: 'ABC-1', lastSetup: null });
    expect(result.status).toBe('pass');
    expect(sh(repo, 'diff', '--name-only', base, result.headCommit)).toBe('src/b.txt');
    expect(sh(repo, 'show', `${result.headCommit}:.claude/source.yaml`)).toBe('synced_at: old');
    expect(result.checks.find(c => c.name === 'setup_restored')).toMatchObject({ exitCode: 0, outputTail: expect.stringContaining('.claude/source.yaml') });
  });
});

describe('verification in the chat (plan 54)', () => {
  it('tells of each command as it starts and ends, setup included, and stops at the one that fails', async () => {
    const repo = tempRepo();
    const base = sh(repo, 'rev-parse', 'HEAD');
    const profile = RepoProfileSchema.parse({ path: repo, setup: ['echo installed'], verify: [{ name: 'lint', command: 'echo clean' }, { name: 'test', command: 'echo "1 failed"; exit 3' }, { name: 'build', command: 'echo built' }] });
    writeFileSync(join(repo, 'src/b.txt'), 'b\n');
    const steps: CheckStep[] = [];
    const { result } = await runVerification({ run, onStep: async s => { steps.push(s); } }, { worktree: repo, jobDir: tempDir('rn-job-'), baseCommit: base, profile, ticketKey: 'ABC-1', lastSetup: null });
    expect(result.status).toBe('fail');
    expect(steps.map(s => s.at === 'start' ? `start ${s.name}: ${s.command}` : `end ${s.ok ? 'ok' : `exit ${s.exitCode}`}`)).toEqual([
      'start setup: echo installed', 'end ok', 'start lint: echo clean', 'end ok', 'start test: echo "1 failed"; exit 3', 'end exit 3',
    ]);
    const ids = steps.map(s => s.id);
    expect([ids[0], ids[2], ids[4]]).toEqual([ids[1], ids[3], ids[5]]);
    expect(new Set(ids).size).toBe(3);
  });

  it('tells of nothing when there is nothing to verify', async () => {
    const { repo, base, profile } = setup([{ name: 't', command: 'true' }]);
    const steps: CheckStep[] = [];
    const { result } = await runVerification({ run, onStep: async s => { steps.push(s); } }, { worktree: repo, jobDir: tempDir('rn-job-'), baseCommit: base, profile, ticketKey: 'ABC-1', lastSetup: null });
    expect(result.failure).toBe('no_changes');
    expect(steps).toEqual([]);
  });

  it('a step is the chat\'s tool call when it starts and that call\'s result when it ends', () => {
    expect(checkItem({ at: 'start', id: 'c1', name: 'lint', command: 'pnpm lint' }))
      .toEqual({ kind: 'tool_use', payload: { id: 'c1', name: 'runner_check', input: { name: 'lint', command: 'pnpm lint' } } });
    expect(checkItem({ at: 'end', id: 'c1', ok: false, exitCode: 2, durationMs: 1200, timedOut: false }))
      .toEqual({ kind: 'tool_result', payload: { id: 'c1', ok: false, exitCode: 2, durationMs: 1200, timedOut: false } });
  });

  it('closes with one sentence: the commit on a pass, the failed check and its last 20 lines on a failure', () => {
    const pass: VerificationResult = { status: 'pass', headCommit: 'abc1234def5678', changedFiles: ['a'], trustedInputs: [], failure: null, checks: [{ name: 'lint', exitCode: 0, durationMs: 5, timedOut: false, outputTail: 'ok' }] };
    expect(verificationSummary(pass)).toBe('The checks passed on commit `abc1234`.');
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    const failed = verificationSummary({ ...failing('test', lines) });
    expect(failed).toContain('`test` failed (exit 1). Its last lines:');
    expect(failed).toContain('line 11\n');
    expect(failed).not.toContain('line 10\n');
    expect(failed).toContain('line 30\n```');
    expect(failed).toContain('The full output is on the Evidence tab.');
    const slow = { ...failing('e2e', 'still going') };
    slow.checks[1] = { ...slow.checks[1]!, timedOut: true };
    expect(verificationSummary(slow)).toContain('`e2e` timed out. Its last lines:');
    expect(verificationSummary({ status: 'fail', headCommit: 'h', changedFiles: [], trustedInputs: [], checks: [], failure: 'no_changes' }))
      .toBe('Nothing to check: the work changed no files.');
    expect(verificationSummary({ status: 'fail', headCommit: 'h', changedFiles: ['.env'], trustedInputs: [], failure: 'forbidden_paths',
      checks: [{ name: 'forbidden_paths', exitCode: 1, durationMs: 0, timedOut: false, outputTail: '.env\nsecrets/key.pem' }] }))
      .toBe('No check ran: the work changed files this project does not allow.\n\n```\n.env\nsecrets/key.pem\n```');
  });
});
