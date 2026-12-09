import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { toClaudeOptions } from '../src/claude.js';
import type { SessionOptions } from '../src/types.js';

const options = (over: Partial<SessionOptions> = {}): SessionOptions => ({
  cwd: 'C:\\data\\jobs\\j1\\worktree', access: 'write', writablePaths: ['C:\\data\\jobs\\j1\\worktree'], deniedReadPaths: [],
  allowedDomains: [], excludedCommands: [], model: '', systemPrompt: '', skills: [], resumeSessionId: null, env: {},
  tools: [{ name: 'shell', description: 'Run a command', schema: z.object({ command: z.string() }), handler: async () => ({ ok: true, text: '' }) }],
  beforeTool: () => ({ allow: true }), ...over,
});

describe('a session whose commands go through the runner (runnerShell)', () => {
  it('has no built-in shell in a write phase, and keeps the edit tools and the runner\'s tools', () => {
    const o = toClaudeOptions(options({ runnerShell: true }));
    expect(o.tools).toEqual(['Read', 'Glob', 'Grep', 'TodoWrite', 'Edit', 'Write', 'NotebookEdit']);
    expect(o.allowedTools).not.toContain('Bash');
    expect(o.allowedTools).toContain('mcp__runner__shell');
    expect(o.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'PowerShell']));
  });

  it('has neither a built-in shell nor the edit tools in a read phase', () => {
    const o = toClaudeOptions(options({ runnerShell: true, access: 'read' }));
    expect(o.tools).toEqual(['Read', 'Glob', 'Grep', 'TodoWrite']);
    expect(o.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit']));
  });

  it('gives subagents the same tools, and a resumed session the same lists', () => {
    const o = toClaudeOptions(options({ runnerShell: true, subagents: true, resumeSessionId: 's1' }));
    expect(o.tools).toContain('Agent');
    expect(o.tools).not.toContain('Bash');
    expect(o.resume).toBe('s1');
  });

  it('has no sandbox settings, since no built-in tool runs a command', () => {
    expect(toClaudeOptions(options({ runnerShell: true }))).not.toHaveProperty('sandbox');
  });

  it('changes nothing when it is not set', () => {
    const o = toClaudeOptions(options());
    expect(o).not.toHaveProperty('tools');
    expect(o.allowedTools).toContain('Bash');
    expect(o.disallowedTools).toEqual([]);
    expect(o.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true });
  });
});
