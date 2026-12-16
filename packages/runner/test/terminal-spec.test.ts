import { describe, it, expect } from 'vitest';
import { RepoProfileSchema, type JobState } from '@runner-next/core';
import { codexPermissionArgs } from '@runner-next/providers';
import { agentTerminal, claudeTerminal, codexTerminal, type TerminalRequest } from '../src/terminal.js';

const request = (over: Partial<TerminalRequest> = {}): TerminalRequest => ({
  job: { id: 'j1', ticketKey: 'ABC-1', config: { subagents: false } } as unknown as JobState, worktree: '/w',
  profile: RepoProfileSchema.parse({ path: '/r', verify: [{ name: 't', command: 'true' }] }),
  provider: 'codex', access: 'read', model: 'gpt-6.1-sol:high', sessionId: 'th-1', writablePaths: [], deniedReadPaths: ['/home/me/.ssh'],
  allowedDomains: [], env: { PATH: '/bin', CODEX_HOME: '/data/codex-home' }, ...over,
});

describe('the attach terminal', () => {
  it('hands the Claude terminal\'s tool hook the paths no agent may read', () => {
    const spec = claudeTerminal(request({ provider: 'claude', model: 'sonnet' }));
    const settings = JSON.parse(spec.args[spec.args.indexOf('--settings') + 1]!) as { hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> } };
    const encoded = settings.hooks.PreToolUse[0]!.hooks[0]!.command.split(' ').at(-1)!;
    expect(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))).toMatchObject({ deniedReadPaths: ['/home/me/.ssh'] });
  });

  it.runIf(process.platform === 'win32')('gives Windows browser sessions only their MCP tools and scoped reads', () => {
    for (const purpose of ['ui_check', 'browser_question'] as const) {
      const spec = claudeTerminal(request({ provider: 'claude', purpose, env: { PATH: '', NPM_TOKEN: 'canary' },
        uiCheck: { browser: 'app', mcpConfigPath: 'mcp.json', brief: 'look', shotsDir: 'C:\\A B\\shots' } }));
      const flag = (name: string) => spec.args[spec.args.indexOf(name) + 1];
      expect(spec.file).toMatch(/claude\.exe$/i);
      expect(flag('--allowedTools')).toContain('mcp__browser');
      expect(flag('--allowedTools')).not.toMatch(/Bash|PowerShell|shell/);
      expect(flag('--disallowedTools')).toContain('Bash,PowerShell');
      expect(flag('--tools')).toBe('Read');
      expect(flag('--settings')).toContain('PreToolUse');
      expect(spec.env.NPM_TOKEN).toBeUndefined();
    }
  });
  it('opens the Codex thread with codex resume, in the worktree, under the same permission profile as the phase', () => {
    const spec = codexTerminal(request());
    expect(spec.file).toBe('codex');
    expect(spec.args.slice(0, 2)).toEqual(['resume', 'th-1']);
    const flag = (f: string) => spec.args[spec.args.indexOf(f) + 1];
    expect(flag('--cd')).toBe('/w');
    expect(flag('--model')).toBe('gpt-6.1-sol');
    expect(flag('--ask-for-approval')).toBe('never');
    expect(spec.args).toEqual(expect.arrayContaining(['-c', 'model_reasoning_effort="high"']));
    expect(spec.args.join(' ')).toContain(codexPermissionArgs({ access: 'read', writablePaths: [], deniedReadPaths: ['/home/me/.ssh'], allowedDomains: [] }).join(' '));
    expect(spec.args.find(a => a.startsWith('developer_instructions='))).toMatch(/attached to this session .* ABC-1.*read-only.*Never commit or push/);
    expect(spec.env.CODEX_HOME).toBe('/data/codex-home');
  });

  it('a paused write phase may write the worktree and the job tmp folder', () => {
    const spec = codexTerminal(request({ access: 'write', writablePaths: ['/w', '/jobs/j1/tmp'] }));
    expect(spec.args.join(' ')).toContain(codexPermissionArgs({ access: 'write', writablePaths: ['/w', '/jobs/j1/tmp'], deniedReadPaths: ['/home/me/.ssh'], allowedDomains: [] }).join(' '));
  });

  it('the Codex terminal gets the job\'s allowed domains through the same arguments as a phase', () => {
    const spec = codexTerminal(request({ allowedDomains: ['nodejs.org'] }));
    expect(spec.args.join(' ')).toContain(codexPermissionArgs({ access: 'read', writablePaths: [], deniedReadPaths: ['/home/me/.ssh'], allowedDomains: ['nodejs.org'] }).join(' '));
  });

  it('with no session yet it starts a new Codex session in the worktree', () => {
    const spec = codexTerminal(request({ sessionId: null }));
    expect(spec.args[0]).not.toBe('resume');
  });

  it('the Claude terminal\'s sandbox takes the job\'s effective domains, not the profile\'s own', () => {
    const profile = RepoProfileSchema.parse({ path: '/r', verify: [{ name: 't', command: 'true' }], network: { allowedDomains: ['registry.npmjs.org'] } });
    const spec = claudeTerminal(request({ provider: 'claude', model: 'sonnet', profile, allowedDomains: ['learn.microsoft.com', 'registry.npmjs.org'] }));
    const settings = JSON.parse(spec.args[spec.args.indexOf('--settings') + 1]!);
    expect(settings.sandbox.network.allowedDomains).toEqual(['learn.microsoft.com', 'registry.npmjs.org']);
  });

  it('picks the terminal of the agent that owns the session', () => {
    if (process.platform === 'win32') {
      for (const provider of ['claude', 'codex'] as const) {
        expect(() => agentTerminal(request({ provider }))).toThrow(/windows_no_terminal/);
      }
      return;
    }
    expect(agentTerminal(request({ provider: 'codex' })).file).toBe('codex');
    expect(agentTerminal(request({ provider: 'claude', model: 'sonnet' }))).toEqual(claudeTerminal(request({ provider: 'claude', model: 'sonnet' })));
  });
});

describe('redraw', () => {
  it('nudges the terminal one row smaller and back, so a full-screen program repaints everything', async () => {
    const { redraw } = await import('../src/terminal.js');
    const sizes: Array<[number, number]> = [];
    const term = { cols: 120, rows: 32, resize(c: number, r: number) { sizes.push([c, r]); this.cols = c; this.rows = r; } };
    redraw(term, 5);
    await new Promise(r => setTimeout(r, 20));
    expect(sizes).toEqual([[120, 31], [120, 32]]);
  });
});
