import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { skillConflicts, SKILL_AUTHORING_GUIDE } from '../src/index.js';

const bundledDir = join(import.meta.dirname, '../../../skills');
const teamDir = join(import.meta.dirname, 'fixtures/team-skills');
const codes = (text: string) => skillConflicts(text).map(c => c.code);

describe('skills that fit the runner', () => {
  it('every bundled skill and every sample team skill passes the check', () => {
    const texts = [
      ...readdirSync(bundledDir).map(d => [d, readFileSync(join(bundledDir, d, 'SKILL.md'), 'utf8')]),
      ...readdirSync(teamDir).map(f => [f, readFileSync(join(teamDir, f), 'utf8')]),
    ];
    expect(texts.length).toBeGreaterThan(10);
    for (const [name, text] of texts) expect([name, skillConflicts(text!)]).toEqual([name, []]);
  });

  it('finds instructions written for an interactive session', () => {
    expect(codes('When the tests pass, git commit -m "feat" and push the branch.')).toEqual(['commits']);
    expect(codes('Run the implementer subagent, which implements, tests, commits, self-reviews.')).toEqual(['commits']);
    expect(codes('Set up a git worktree for the story before starting.')).toEqual(['branches']);
    expect(codes('Ask questions one at a time. Wait for the user\'s response before you continue.')).toEqual(['waits_for_person']);
    expect(codes('Present each section and get user approval after each section.')).toEqual(['waits_for_person']);
    expect(codes('Save the plan to docs/plans/<KEY>-plan.md.')).toEqual(['writes_files']);
    expect(codes('Call Atlassian:getJiraIssue with fields ["*all"].')).toEqual(['outside_tools']);
    expect(codes('Try to read the Jira issue directly first.')).toEqual(['outside_tools']);
    expect(codes('Halt unless the Chrome DevTools MCP is installed.')).toEqual(['outside_tools']);
    expect(codes('REQUIRED SUB-SKILL: Use superpowers:executing-plans.')).toEqual(['loads_skills']);
  });

  it('a sentence that forbids the thing is not a conflict', () => {
    expect(codes('Do not commit; the runner commits after the gates. Never push. It is not saved to docs/plans/.')).toEqual([]);
    expect(codes('Do not ask questions one at a time and do not wait for approval of each section.')).toEqual([]);
  });

  it('each conflict says what to do instead, and is reported once', () => {
    const [c, ...rest] = skillConflicts('git commit now. Then git commit again.');
    expect(rest).toEqual([]);
    expect(c).toMatchObject({ code: 'commits', quote: 'git commit now.' });
    expect(c!.fix).toMatch(/runner commits/);
  });

  it('the guide names the front matter, the submit tools, decisions and what not to do', () => {
    for (const s of ['phases:', 'submit_plan', 'decisions', 'ask_operator', 'commit', 'docs/']) expect(SKILL_AUTHORING_GUIDE).toContain(s);
  });
});
