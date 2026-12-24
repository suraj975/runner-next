import { describe, it, expect } from 'vitest';
import { reduce, replay, gateSubject } from '../src/index.js';
import { ev, created, standardRun, upTo, user, config, completedRun, legacyRun } from './fixtures.js';

const atImplementation = () => replay(upTo(7));
const atVerification = () => replay(upTo(10));

describe('reduce', () => {
  it('created job is queued at the first phase', () => {
    const s = reduce(null, created());
    expect(s.status).toBe('queued');
    expect(s.phase).toBe('analysis');
    expect(s.eventSeq).toBe(1);
    expect(reduce(null, created('quick')).phase).toBe('implementation');
  });

  it('first claim moves to preflight, later claims do not', () => {
    const claimed = replay(upTo(1));
    expect(claimed.status).toBe('preflight');
    const passed = replay(upTo(2));
    expect(passed.status).toBe('queued');
    expect(passed.baseCommit).toBe('base');
    const again = reduce(passed, ev({ type: 'job.claimed', holderId: 'r2', driver: 'daemon', generation: 2 }));
    expect(again.status).toBe('queued');
  });

  it('a retry after a failed preflight runs the preflight again, since the job has no base commit or branch yet', () => {
    const failed = reduce(replay(upTo(1)), ev({ type: 'preflight.failed', check: 'windows_sandbox', output: 'codex app-server exited (1)' }));
    expect(failed).toMatchObject({ status: 'needs_input', reason: 'preflight_failed', reasonDetail: 'codex app-server exited (1)', baseCommit: null });
    expect(reduce(failed, ev({ type: 'preflight.failed', check: 'worktree', output: 'no such branch' })).reasonDetail).toBe('no such branch');
    const retried = reduce(failed, ev({ type: 'job.retried' }, { actor: user }));
    expect(retried).toMatchObject({ status: 'preflight', reason: null, baseCommit: null });
    const passed = reduce(retried, ev({ type: 'preflight.passed', baseCommit: 'base', branch: 'runner/t-1' }));
    expect(passed).toMatchObject({ status: 'queued', baseCommit: 'base', branch: 'runner/t-1' });
  });

  it('a retry after a failed phase queues that phase, as before', () => {
    const failed = reduce(atVerification(), ev({ type: 'phase.failed', phaseId: 'verification', reason: 'verification_failed', fingerprint: 'f1' }, { phaseRunId: 'pr3' }));
    expect(reduce(failed, ev({ type: 'job.retried' }, { actor: user })).status).toBe('queued');
  });

  it('analysis success opens the plan gate', () => {
    const s = replay(upTo(5));
    expect(s.status).toBe('waiting');
    expect(s.gate).toBe('plan');
    expect(s.currentPhaseRunId).toBeNull();
    expect(gateSubject(s)).toBe('plan@1');
  });

  it('plan approval records the approved revision and queues implementation', () => {
    const s = replay(upTo(6));
    expect(s.approvedPlanRevision).toBe(1);
    expect(s.status).toBe('queued');
    expect(s.phase).toBe('implementation');
    expect(s.gate).toBeNull();
  });

  it('verification failure routes back to implementation', () => {
    const s = reduce(atVerification(), ev({ type: 'phase.failed', phaseId: 'verification', reason: 'verification_failed', fingerprint: 'f1' }, { phaseRunId: 'pr3' }));
    expect(s.status).toBe('queued');
    expect(s.phase).toBe('implementation');
    expect(s.lastFailureFingerprint.verification).toBe('f1');
  });

  it('same verification fingerprint twice blocks the job', () => {
    let s = reduce(atVerification(), ev({ type: 'phase.failed', phaseId: 'verification', reason: 'verification_failed', fingerprint: 'f1' }, { phaseRunId: 'pr3' }));
    s = reduce(s, ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 2 }, { phaseRunId: 'pr6' }));
    s = reduce(s, ev({ type: 'phase.succeeded', phaseId: 'implementation' }, { phaseRunId: 'pr6' }));
    s = reduce(s, ev({ type: 'phase.started', phaseId: 'verification', attemptNo: 2 }, { phaseRunId: 'pr7' }));
    s = reduce(s, ev({ type: 'phase.failed', phaseId: 'verification', reason: 'verification_failed', fingerprint: 'f1' }, { phaseRunId: 'pr7' }));
    expect(s.status).toBe('needs_input');
    expect(s.reason).toBe('repeated_failure');
  });

  it('a push that finds the pull request branch moved stops for the operator at once, with the remote head', () => {
    const s = replay([...upTo(15), ev({ type: 'phase.failed', phaseId: 'push', reason: 'branch_moved', detail: 'f00d' }, { phaseRunId: 'pr5' })]);
    expect(s).toMatchObject({ status: 'needs_input', reason: 'branch_moved', reasonDetail: 'f00d', phase: 'push' });
  });

  it('a failed phase keeps its detail while the job is stopped for that reason, and drops it when the job moves on', () => {
    const failed = (attemptNo: number) => [
      ev({ type: 'phase.started', phaseId: 'ui_check', attemptNo }, { phaseRunId: `p${attemptNo}` }),
      ev({ type: 'phase.failed', phaseId: 'ui_check', reason: 'preview_failed', detail: 'port 5055 is in use by the admin preview of job j2' }, { phaseRunId: `p${attemptNo}` }),
    ];
    const before = [created('standard-ui')];
    const once = replay([...before, ...failed(1)]);
    expect(once).toMatchObject({ status: 'queued', reason: null, reasonDetail: null });
    const stopped = replay([...before, ...failed(1), ...failed(2)]);
    expect(stopped).toMatchObject({ status: 'needs_input', reason: 'attempts_exhausted', reasonDetail: 'port 5055 is in use by the admin preview of job j2' });
    expect(reduce(stopped, ev({ type: 'cost.recorded', provider: 'claude', model: 'sonnet', usd: 0, source: 'reported', inputTokens: 0, outputTokens: 0, cachedTokens: 0 })).reasonDetail).toBe('port 5055 is in use by the admin preview of job j2');
    expect(reduce(stopped, ev({ type: 'job.retried' }, { actor: user })).reasonDetail).toBeNull();
    expect(replay([...before, ...failed(1), ev({ type: 'phase.started', phaseId: 'ui_check', attemptNo: 2 }, { phaseRunId: 'p2' }), ev({ type: 'phase.failed', phaseId: 'ui_check', reason: 'no_output' }, { phaseRunId: 'p2' })]).reasonDetail).toBeNull();
  });

  it('a phase the account\'s usage limit stopped waits for the operator at once, with the agent\'s line', () => {
    const line = "You've hit your individual spend limit · your 5-hour limit resets 4:40pm";
    const s = replay([...upTo(7), ev({ type: 'phase.failed', phaseId: 'implementation', reason: 'usage_limit', detail: line }, { phaseRunId: 'pr2' })]);
    expect(s).toMatchObject({ status: 'needs_input', reason: 'usage_limit', reasonDetail: line, phase: 'implementation' });
    expect(s.attempts.implementation).toBe(1);
  });

  it('a check that could not start stops the job at verification for the operator, with no fix round', () => {
    const line = 'The test check could not start on this runner, so no fix round was started. Fix the runner machine, then press Retry. (could not start: spawn /bin/sh ENOENT)';
    const s = reduce(atVerification(), ev({ type: 'phase.failed', phaseId: 'verification', reason: 'check_not_started', detail: line }, { phaseRunId: 'pr3' }));
    expect(s).toMatchObject({ status: 'needs_input', reason: 'check_not_started', reasonDetail: line, phase: 'verification' });
    expect(reduce(s, ev({ type: 'job.retried' }, { actor: user }))).toMatchObject({ status: 'queued', phase: 'verification' });
  });

  it('a stalled phase goes to needs_input instead of retrying', () => {
    const s = replay([...upTo(7), ev({ type: 'phase.failed', phaseId: 'implementation', reason: 'stalled' }, { phaseRunId: 'pr2' })]);
    expect(s).toMatchObject({ status: 'needs_input', reason: 'stalled', phase: 'implementation' });
  });

  it('exhausted attempts block the job', () => {
    let s = replay(upTo(2));
    s = reduce(s, ev({ type: 'phase.started', phaseId: 'analysis', attemptNo: 2 }, { phaseRunId: 'p' }));
    s = reduce(s, ev({ type: 'phase.failed', phaseId: 'analysis', reason: 'missing_output' }, { phaseRunId: 'p' }));
    expect(s.status).toBe('needs_input');
    expect(s.reason).toBe('attempts_exhausted');
  });

  it('question blocks and answer resumes the running phase', () => {
    let s = reduce(atImplementation(), ev({ type: 'question.asked', questionId: 'q1', question: 'which?', options: ['a', 'b'] }, { phaseRunId: 'pr2' }));
    expect(s.status).toBe('needs_input');
    expect(s.reason).toBe('question');
    expect(s.pendingQuestionId).toBe('q1');
    s = reduce(s, ev({ type: 'question.answered', questionId: 'q1', answer: 'a' }, { actor: user }));
    expect(s.status).toBe('running');
    expect(s.pendingQuestionId).toBeNull();
  });

  it('pause then resume restores the prior status', () => {
    let s = reduce(atImplementation(), ev({ type: 'job.paused' }, { actor: user }));
    expect(s.status).toBe('paused');
    expect(s.pausedFrom).toBe('running');
    s = reduce(s, ev({ type: 'job.resumed' }, { actor: user }));
    expect(s.status).toBe('running');
    expect(s.pausedFrom).toBeNull();
  });

  it('replays a job created and configured before the budget was removed, without the budget', () => {
    const [created, ...rest] = upTo(6);
    const old = { ...created!, config: { ...config, budgetUsd: 20 } } as unknown as typeof created;
    let s = replay([old!, ...rest]);
    s = reduce(s, ev({ type: 'job.configured', config: { ...config, model: 'opus', budgetUsd: 50 } } as never, { actor: user }));
    expect(s.config).toEqual({ ...config, model: 'opus', environment: null, skillTemplate: null });
    expect('budgetUsd' in s.config).toBe(false);
  });

  it('rewind to analysis clears plan approval and later attempts', () => {
    const s = reduce(atVerification(), ev({ type: 'job.rewound', toPhase: 'analysis', worktree: 'keep' }, { actor: user }));
    expect(s.status).toBe('queued');
    expect(s.phase).toBe('analysis');
    expect(s.approvedPlanRevision).toBeNull();
    expect(s.attempts).toEqual({});
    expect(s.currentPhaseRunId).toBeNull();
    expect(s.worktreeResetPending).toBe(false);
  });

  it('rewind with worktree reset is pending until the next phase starts', () => {
    let s = reduce(atVerification(), ev({ type: 'job.rewound', toPhase: 'implementation', worktree: 'reset' }, { actor: user }));
    expect(s.worktreeResetPending).toBe(true);
    s = reduce(s, ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: 1 }, { phaseRunId: 'p9' }));
    expect(s.worktreeResetPending).toBe(false);
  });

  it('a plan revised during implementation reopens the plan gate and clears approval', () => {
    const s = reduce(atImplementation(), ev({ type: 'plan.revised', artifactId: 'a2', revision: 2 }, { actor: user }));
    expect(s.status).toBe('waiting');
    expect(s.gate).toBe('plan');
    expect(s.approvedPlanRevision).toBeNull();
    expect(s.planRevision).toBe(2);
    expect(s.currentPhaseRunId).toBeNull();
    expect(gateSubject(s)).toBe('plan@2');
  });

  it('lease release while running requeues and clears the phase run', () => {
    const s = reduce(atImplementation(), ev({ type: 'lease.released', reason: 'expired' }, { actor: { kind: 'system', id: 'sweeper' } }));
    expect(s.status).toBe('queued');
    expect(s.phase).toBe('implementation');
    expect(s.currentPhaseRunId).toBeNull();
  });

  it('push success leaves the job waiting at the PR approval, with the pull request open', () => {
    const s = replay(standardRun());
    expect(s).toMatchObject({ status: 'waiting', gate: 'pr_gate', phase: 'pr_gate', prGate: true, prState: 'open' });
    expect(s.prUrl).toBe('local://runner/abc-1');
    expect(s.headCommit).toBe('abc');
    expect(gateSubject(s)).toBe('commit@abc');
  });

  it('marking complete at the PR approval ends the job done', () => {
    const s = replay(completedRun());
    expect(s).toMatchObject({ status: 'done', phase: null, gate: null, previews: {} });
  });

  it('an event stream from before the PR approval replays to done straight after the push', () => {
    const s = replay(legacyRun());
    expect(s).toMatchObject({ status: 'done', phase: null, gate: null, prGate: false, prState: null, prUrl: 'local://runner/abc-1' });
  });

  it('replay of a full standard run ends done with eventSeq equal to the event count', () => {
    const events = standardRun();
    const s = replay(events);
    expect(s.eventSeq).toBe(events.length);
    expect(s.spentUsd).toBe(3);
  });

  it('reduce on null state with a non-create event throws', () => {
    expect(() => reduce(null, ev({ type: 'job.paused' }, { actor: user }))).toThrow();
  });
});

describe('reduce, gate details', () => {
  it('while waiting at a gate the phase names the gate, and retry after a rejection re-runs the agent phase before it', () => {
    let s = replay(upTo(5));
    expect(s.phase).toBe('plan');
    s = reduce(s, ev({ type: 'gate.decided', gate: 'plan', decision: 'reject', subject: 'plan@1', note: 'no' }, { actor: user }));
    expect(s.status).toBe('needs_input');
    expect(s.reason).toBe('gate_rejected');
    s = reduce(s, ev({ type: 'job.retried' }, { actor: user }));
    expect(s.status).toBe('queued');
    expect(s.phase).toBe('analysis');
    expect(s.gate).toBeNull();
  });
});

describe('a review that ends without a verdict', () => {
  const atReview = () => replay(upTo(12));
  const fail = (reason: string, attemptNo: number, fingerprint?: string) => [
    ev({ type: 'phase.started', phaseId: 'review', attemptNo }, { phaseRunId: `rv${attemptNo}` }),
    ev({ type: 'phase.failed', phaseId: 'review', reason, ...(fingerprint ? { fingerprint } : {}) }, { phaseRunId: `rv${attemptNo}` }),
  ];

  it('runs review again when the agent gave nothing, and goes back to implementation only when changes are asked for', () => {
    expect(atReview()).toMatchObject({ status: 'running', phase: 'review' });
    for (const reason of ['missing_output', 'provider_error', 'provider_unavailable', 'mcp_env_missing']) {
      const s = reduce(atReview(), ev({ type: 'phase.failed', phaseId: 'review', reason }, { phaseRunId: 'pr4' }));
      expect(s, reason).toMatchObject({ status: 'queued', phase: 'review' });
    }
    const asked = reduce(atReview(), ev({ type: 'phase.failed', phaseId: 'review', reason: 'changes_requested' }, { phaseRunId: 'pr4' }));
    expect(asked).toMatchObject({ status: 'queued', phase: 'implementation' });
  });

  it('waits for the operator once review has used its attempts', () => {
    let s = reduce(atReview(), ev({ type: 'phase.failed', phaseId: 'review', reason: 'missing_output' }, { phaseRunId: 'pr4' }));
    for (const e of [...fail('missing_output', 2), ...fail('missing_output', 3)]) s = reduce(s, e);
    expect(s).toMatchObject({ status: 'needs_input', phase: 'review', reason: 'attempts_exhausted' });
  });

  it('the same error twice waits for the operator', () => {
    let s = reduce(atReview(), ev({ type: 'phase.failed', phaseId: 'review', reason: 'provider_error', fingerprint: 'f1' }, { phaseRunId: 'pr4' }));
    for (const e of fail('provider_error', 2, 'f1')) s = reduce(s, e);
    expect(s).toMatchObject({ status: 'needs_input', reason: 'repeated_failure' });
  });
});
