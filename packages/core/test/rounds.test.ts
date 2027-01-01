import { describe, it, expect } from 'vitest';
import { extraRounds } from '../src/rounds.js';
import { ev, standardRun, user } from './fixtures.js';

const build = (n: number) => ev({ type: 'phase.started', phaseId: 'implementation', attemptNo: n }, { phaseRunId: `b${n}` });
const failed = (phaseId: string, reason: string) => ev({ type: 'phase.failed', phaseId, reason });
const sentBack = (body: string) => ev({ type: 'job.sent_back', body }, { actor: user });

describe('why a job was built again (plan 84)', () => {
  it('a job built once has no extra round', () => {
    expect(extraRounds(standardRun())).toEqual({ builds: 1, rounds: [] });
    expect(extraRounds([])).toEqual({ builds: 0, rounds: [] });
  });

  it('names what sent it back each time: the last thing before that build', () => {
    const { builds, rounds } = extraRounds([
      build(1), failed('verification', 'verification_failed'),
      build(2), failed('review', 'changes_requested'),
      build(3), sentBack('Use the shared table'),
      build(4), ev({ type: 'job.sent_back', body: 'The browser check failed 1 criterion; fix it.', browserCheck: { failed: 1, round: 1, maxRounds: 2 } }),
      build(5), ev({ type: 'job.continued', body: 'Only English', round: 2 }, { actor: user }),
      build(6), ev({ type: 'job.continued', body: '', round: 3, prComments: [{ id: 'c1', author: 'sara', body: 'Rename it' }] as never }, { actor: user }),
      build(7), ev({ type: 'job.rewound', toPhase: 'analysis', worktree: 'reset' }, { actor: user }),
      build(8),
    ]);
    expect(builds).toBe(8);
    expect(rounds.map(r => r.reason)).toEqual(['tests', 'review', 'asked', 'browser', 'asked', 'pr_comments', 'gone_back']);
  });

  it('a send-back of what the browser check found counts for the browser check', () => {
    expect(extraRounds([build(1), sentBack('The browser check of commit abc1234 failed these criteria. Fix them.\n- the total'), build(2)]).rounds[0]!.reason).toBe('browser');
    expect(extraRounds([build(1), failed('ui_check', 'ui_check_by_operator'), sentBack('Move the button'), build(2)]).rounds[0]!.reason).toBe('asked');
  });

  it('a retry is not a reason: the failure before it is, and a build that stopped by itself is told as that', () => {
    const retried = ev({ type: 'job.retried' }, { actor: user });
    expect(extraRounds([build(1), failed('verification', 'verification_failed'), retried, build(2)]).rounds[0]!.reason).toBe('tests');
    expect(extraRounds([build(1), failed('implementation', 'provider_error'), retried, build(2)]).rounds[0]!.reason).toBe('stopped');
    expect(extraRounds([build(1), build(2)]).rounds[0]!.reason).toBe('stopped');
  });
});
