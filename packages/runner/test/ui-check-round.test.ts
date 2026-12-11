import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RepoProfileSchema, type JobState } from '@runner-next/core';
import { uiCheckRound } from '../src/loop.js';
import { tempRepo, sh } from './gitutil.js';

const profile = (everyRound: 'changed' | 'all') => RepoProfileSchema.parse({ path: '/src/app', verify: [{ name: 'test', command: 'true' }], browserCheck: { everyRound } });
const job = (checkRequest: string | null) => ({ checkRequest }) as JobState;

describe('what a browser check after a change is given (plan 48)', () => {
  const repo = tempRepo({ 'src/RefundTable.tsx': 'a\n', 'src/RefundFilter.tsx': 'b\n' });
  const checked = sh(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'src/RefundTable.tsx'), 'a\nreason\n');
  sh(repo, 'commit', '-qam', 'reason column');
  const previous = JSON.stringify({ commit: checked, criteria: [] });

  it('the request, the last check and the files changed since the commit it checked', async () => {
    expect(await uiCheckRound(repo, job('Show the reason'), profile('changed'), previous)).toEqual({ request: 'Show the reason', previous, changedFiles: ['src/RefundTable.tsx'] });
  });

  it('with Check everything every round: only the request', async () => {
    expect(await uiCheckRound(repo, job('Show the reason'), profile('all'), previous)).toEqual({ request: 'Show the reason', previous: null, changedFiles: [] });
  });

  it('a first check with no request gets nothing extra; a commit that is gone means every criterion', async () => {
    expect(await uiCheckRound(repo, job(null), profile('changed'), null)).toBeNull();
    expect(await uiCheckRound(repo, job(null), profile('changed'), JSON.stringify({ commit: 'f'.repeat(40) }))).toBeNull();
  });
});
