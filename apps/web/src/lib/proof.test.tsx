import { describe, it, expect } from 'vitest';
import { proof } from './proof';

describe('proof', () => {
  it('lists what was proven before a push: checks, review, browser check', () => {
    const verification = JSON.stringify({ status: 'pass', checks: [{ name: 'lint' }, { name: 'test' }] });
    const review = JSON.stringify({ verdict: 'approve' });
    const ui = JSON.stringify({ commit: 'abc', criteria: [{ status: 'passed' }, { status: 'failed' }, { status: 'code_level' }] });
    expect(proof({ verification, review, ui_check: ui }, 'def').at(-1)).toEqual({ ok: null, text: 'Browser check is from an earlier commit' });
    expect(proof({ verification, review, ui_check: ui }, null).at(-1)).toEqual({ ok: null, text: 'Browser check is from an earlier commit' });
    expect(proof({ verification, review, ui_check: ui }, 'abc')).toEqual([
      { ok: true, text: 'Checks passed (lint, test)' },
      { ok: true, text: 'Review: approve' },
      { ok: false, text: 'Browser check: 1 of 2 UI criteria failed (not blocking)' },
    ]);
  });

  it('says what is missing', () => {
    expect(proof({}, 'abc')).toEqual([{ ok: null, text: 'Checks not run yet' }, { ok: null, text: 'Not reviewed yet' }]);
    expect(proof({ verification: JSON.stringify({ status: 'fail', failure: 'test exited 1', checks: [] }) }, 'abc')[0]).toEqual({ ok: false, text: 'Checks failed: test exited 1' });
  });

  it('says who skipped the browser check, unless this commit was checked after all', () => {
    const ui = JSON.stringify({ commit: 'abc', criteria: [{ status: 'passed' }] });
    expect(proof({}, 'abc', 'alice').at(-1)).toEqual({ ok: null, text: 'Browser check skipped by alice' });
    expect(proof({ ui_check: ui }, 'def', 'alice').at(-1)).toEqual({ ok: null, text: 'Browser check skipped by alice' });
    expect(proof({ ui_check: ui }, 'abc', 'alice').at(-1)).toEqual({ ok: true, text: 'Browser check: 1 UI criteria passed' });
  });
});
