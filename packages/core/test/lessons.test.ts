import { describe, it, expect } from 'vitest';
import { DEFAULT_LESSON_PHASES, LessonEditSchema, lessonKey, lessonsForPhase, repeatedFailureLesson, type KeptLesson } from '../src/lessons.js';

const kept = (text: string, repoId: string | null, phases = DEFAULT_LESSON_PHASES): KeptLesson => ({ text, repoId, phases: [...phases] });

describe('lessons', () => {
  it('a lesson is one line of at most 300 characters, given to known phases', () => {
    expect(LessonEditSchema.parse({ text: '  Use the shared DataTable.  ' })).toEqual({ text: 'Use the shared DataTable.' });
    expect(LessonEditSchema.safeParse({ text: '' }).error?.issues[0]?.message).toBe('a lesson needs some text');
    expect(LessonEditSchema.safeParse({ text: 'x'.repeat(301) }).error?.issues[0]?.message).toBe('a lesson is at most 300 characters');
    expect(LessonEditSchema.safeParse({ phases: ['deploy'] }).success).toBe(false);
    expect(LessonEditSchema.safeParse({ phases: [] }).error?.issues[0]?.message).toBe('a lesson is given in at least one phase');
    expect(DEFAULT_LESSON_PHASES).toEqual(['analysis', 'implementation', 'fix', 'review']);
  });

  it('two lessons that differ only in case, spaces or the final full stop are the same', () => {
    expect(lessonKey('Use the  shared DataTable.')).toBe(lessonKey('use the shared datatable'));
    expect(lessonKey('Use the plain table')).not.toBe(lessonKey('Use the shared DataTable'));
  });

  it('a phase gets its own lessons: the repo\'s first, then those for every repo', () => {
    const all = [
      kept('every repo, all phases', null),
      kept('repo, review only', 'r1', ['review']),
      kept('repo, implementation', 'r1', ['implementation']),
      kept('browser only', 'r1', ['ui_check']),
    ];
    expect(lessonsForPhase(all, 'implementation', null)).toEqual({ repo: ['repo, implementation'], every: ['every repo, all phases'] });
    expect(lessonsForPhase(all, 'implementation', 'review')).toEqual({ repo: [], every: ['every repo, all phases'] });
    expect(lessonsForPhase(all, 'ui_check', null)).toEqual({ repo: ['browser only'], every: [] });
    expect(lessonsForPhase(all, 'verification', null)).toEqual({ repo: [], every: [] });
  });

  it('a repeated failure is put in plain words, and failures that say nothing about the repo are not', () => {
    expect(repeatedFailureLesson({ phaseId: 'verification', reason: 'verification_failed', fingerprint: 'test:src/a.test.ts', detail: undefined }))
      .toBe('The verification step failed the same way twice (verification_failed): test:src/a.test.ts');
    expect(repeatedFailureLesson({ phaseId: 'push', reason: 'forbidden_paths' })).toBe('The push step failed the same way twice (forbidden_paths).');
    const hash = '0b5d04d0'.repeat(8);
    const check = (outputTail: string) => ({ name: 'lint', outputTail });
    expect(repeatedFailureLesson({ phaseId: 'verification', reason: 'verification_failed', fingerprint: hash, check: check('> eslint .\n\nsrc/a.ts\n  3:1  error  Unexpected any\n\n1 problem\n') }))
      .toBe('The lint check failed the same way twice: 3:1 error Unexpected any');
    expect(repeatedFailureLesson({ phaseId: 'verification', reason: 'verification_failed', fingerprint: hash, check: check('it stopped here\n') }))
      .toBe('The lint check failed the same way twice: it stopped here');
    expect(repeatedFailureLesson({ phaseId: 'verification', reason: 'verification_failed', fingerprint: hash })).toBeNull();
    for (const reason of ['provider_error', 'provider_unavailable', 'stalled', 'missing_output', 'mcp_env_missing', 'changes_requested', 'ui_check_by_operator', 'usage_limit']) {
      expect(repeatedFailureLesson({ phaseId: 'review', reason })).toBeNull();
    }
    expect(repeatedFailureLesson({ phaseId: 'ui_check', reason: 'preview_failed', detail: 'x'.repeat(400) })!.length).toBeLessThanOrEqual(300);
  });
});
