import { describe, it, expect } from 'vitest';
import { RepoProfileSchema } from '../src/index.js';

const minimal = { path: '/Users/me/src/app', verify: [{ name: 'test', command: 'npm test' }] };

describe('RepoProfileSchema', () => {
  it('accepts a minimal profile and fills defaults', () => {
    const p = RepoProfileSchema.parse(minimal);
    expect(p).toEqual({
      path: '/Users/me/src/app', defaultBase: 'main', preflight: [], setup: [], verify: [{ name: 'test', command: 'npm test' }],
      network: { allowedDomains: [] }, sandbox: { excludedCommands: [] }, ports: { from: 5100, to: 5199 },
      forbiddenPaths: ['.claude/', '.codex/', '.agents/'], trustedPaths: [], dependencyDirs: { paths: [], mode: 'clone' }, reviewGuidelines: 'REVIEW.md', repoSkills: [], skillSwitches: {}, environments: [], skillTemplate: 'standard', instructionFiles: ['CLAUDE.md', 'AGENTS.md'], codeHost: { type: 'local' }, pullRequest: { titleFormat: '{key}: {summary}' },
      browserCheck: { tool: 'playwright', onFail: 'report', maxFixRounds: 2, everyRound: 'changed' },
    });
  });

  it('rejects a relative path, an empty verify list, and ports.from > ports.to', () => {
    expect(RepoProfileSchema.safeParse({ ...minimal, path: 'src/app' }).success).toBe(false);
    expect(RepoProfileSchema.safeParse({ ...minimal, verify: [] }).success).toBe(false);
    expect(RepoProfileSchema.safeParse({ ...minimal, ports: { from: 6000, to: 5000 } }).success).toBe(false);
  });

  it('rejects an expect value that is not a valid regex', () => {
    expect(RepoProfileSchema.safeParse({ ...minimal, preflight: [{ name: 'dotnet', command: 'dotnet --list-sdks', expect: '8.0[' }] }).success).toBe(false);
    expect(RepoProfileSchema.safeParse({ ...minimal, preflight: [{ name: 'dotnet', command: 'dotnet --list-sdks', expect: '^8\\.0' }] }).success).toBe(true);
  });

  it('a code host may name its HTTPS remote', () => {
    expect(RepoProfileSchema.parse({ ...minimal, codeHost: { type: 'github', remote: 'https://github.com/acme/api.git' } }).codeHost).toEqual({ type: 'github', remote: 'https://github.com/acme/api.git' });
    expect(RepoProfileSchema.safeParse({ ...minimal, codeHost: { type: 'github', remote: 'not a url' } }).success).toBe(false);
  });

  it('a PR title format must name the ticket key', () => {
    expect(RepoProfileSchema.parse({ ...minimal, pullRequest: { titleFormat: '{key} {summary}' } }).pullRequest.titleFormat).toBe('{key} {summary}');
    expect(RepoProfileSchema.safeParse({ ...minimal, pullRequest: { titleFormat: '{summary}' } }).success).toBe(false);
  });

  it('a browser check may fix its failures, between 1 and 5 rounds', () => {
    expect(RepoProfileSchema.parse({ ...minimal, browserCheck: { tool: 'chrome-devtools', onFail: 'fix' } }).browserCheck).toEqual({ tool: 'chrome-devtools', onFail: 'fix', maxFixRounds: 2, everyRound: 'changed' });
    expect(RepoProfileSchema.parse({ ...minimal, browserCheck: { everyRound: 'all' } }).browserCheck.everyRound).toBe('all');
    expect(RepoProfileSchema.parse({ ...minimal, browserCheck: { maxFixRounds: 5 } }).browserCheck.maxFixRounds).toBe(5);
    for (const maxFixRounds of [0, 6, 1.5]) expect(RepoProfileSchema.safeParse({ ...minimal, browserCheck: { maxFixRounds } }).success).toBe(false);
    expect(RepoProfileSchema.safeParse({ ...minimal, browserCheck: { onFail: 'block' } }).success).toBe(false);
    expect(RepoProfileSchema.safeParse({ ...minimal, browserCheck: { tool: 'selenium' } }).success).toBe(false);
  });

  it('a default template must be a known pipeline', () => {
    expect(RepoProfileSchema.parse({ ...minimal, defaultTemplate: 'standard-ui' }).defaultTemplate).toBe('standard-ui');
    const bad = RepoProfileSchema.safeParse({ ...minimal, defaultTemplate: 'turbo' });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues[0]!.message).toContain('standard-ui');
  });

  it('defaults for new jobs name an agent as provider:model', () => {
    const p = RepoProfileSchema.parse({ ...minimal, jobDefaults: { agent: 'claude:opus', review: 'codex:gpt-6.1', autopilot: true, subagents: false } });
    expect(p.jobDefaults).toEqual({ agent: 'claude:opus', review: 'codex:gpt-6.1', autopilot: true, subagents: false });
    expect(RepoProfileSchema.parse({ ...minimal, jobDefaults: { review: null } }).jobDefaults).toEqual({ review: null });
    expect(RepoProfileSchema.safeParse({ ...minimal, jobDefaults: { agent: 'opus' } }).success).toBe(false);
    expect(RepoProfileSchema.safeParse({ ...minimal, jobDefaults: { agent: 'gemini:pro' } }).success).toBe(false);
    expect(RepoProfileSchema.safeParse({ ...minimal, jobDefaults: { model: 'opus' } }).success).toBe(false);
  });

  it('rejects unknown keys', () => {
    expect(RepoProfileSchema.safeParse({ ...minimal, docker: true }).success).toBe(false);
  });
});
