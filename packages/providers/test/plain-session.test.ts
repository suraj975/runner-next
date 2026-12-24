import { describe, it, expect } from 'vitest';
import { taskEvent, toPlainClaudeOptions, historyFrom, claudeSessionRow } from '../src/claude.js';
import { FakeAdapter } from '../src/fake.js';

const plain = { cwd: '/home/me/.runner-next/sessions/s1', model: 'opus', resumeSessionId: null, env: { HOME: '/home/me', GITHUB_TOKEN: 'x' }, mcpServers: [], chrome: true, appendSystemPrompt: '' };

describe('a plain session (plan 66)', () => {
  it('loads the person\'s own settings, asks nothing and has no sandbox or tool lists', () => {
    const o = toPlainClaudeOptions(plain);
    expect(o).toMatchObject({ cwd: plain.cwd, model: 'opus', settingSources: ['user', 'project', 'local'], permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true, env: plain.env });
    expect(o).not.toHaveProperty('sandbox');
    expect(o).not.toHaveProperty('allowedTools');
    expect(o).not.toHaveProperty('hooks');
    expect(o.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code' });
  });

  it('turns on Claude in Chrome', () => {
    expect(toPlainClaudeOptions(plain).extraArgs).toEqual({ chrome: null });
    expect(toPlainClaudeOptions({ ...plain, chrome: false })).not.toHaveProperty('extraArgs');
  });

  it('resumes its conversation and adds the connectors', () => {
    const o = toPlainClaudeOptions({ ...plain, resumeSessionId: 'c-1', mcpServers: [{ name: 'jira', url: 'https://mcp.example/jira', headers: { Authorization: 'Basic y' } }, { name: 'ado', command: 'npx', args: ['ado'] }] });
    expect(o.resume).toBe('c-1');
    expect(o.mcpServers).toEqual({ jira: { type: 'http', url: 'https://mcp.example/jira', headers: { Authorization: 'Basic y' } }, ado: { type: 'stdio', command: 'npx', args: ['ado'] } });
  });

  it('leaves the model to Claude when none is chosen', () => {
    expect(toPlainClaudeOptions({ ...plain, model: '' })).not.toHaveProperty('model');
  });

  it('adds the note on where it runs to Claude Code\'s own prompt', () => {
    expect(toPlainClaudeOptions({ ...plain, appendSystemPrompt: 'You run in Runner Next.' }).systemPrompt).toEqual({ type: 'preset', preset: 'claude_code', append: 'You run in Runner Next.' });
  });

  it('turns the SDK\'s task messages into agents that start and end, and leaves housekeeping out', () => {
    const known = new Map();
    const base = { type: 'system' as const };
    expect(taskEvent({ ...base, subtype: 'task_started', task_id: 't1', description: 'Map the API', task_type: 'local_agent' }, known))
      .toEqual({ type: 'task', id: 't1', what: 'agent', description: 'Map the API', state: 'running' });
    expect(taskEvent({ ...base, subtype: 'task_started', task_id: 't2', description: 'npm test', task_type: 'local_bash' }, known)).toMatchObject({ what: 'command' });
    expect(taskEvent({ ...base, subtype: 'task_started', task_id: 't3', description: 'watch', ambient: true }, known)).toBeNull();
    expect(taskEvent({ ...base, subtype: 'task_progress', task_id: 't1' }, known)).toBeNull();
    expect(taskEvent({ ...base, subtype: 'task_notification', task_id: 't1', status: 'completed', summary: 'Found 12 routes' }, known))
      .toEqual({ type: 'task', id: 't1', what: 'agent', description: 'Map the API', state: 'completed', summary: 'Found 12 routes' });
    expect(taskEvent({ ...base, subtype: 'task_updated', task_id: 't2', patch: { status: 'killed' } }, known)).toMatchObject({ id: 't2', state: 'stopped' });
    expect(taskEvent({ ...base, subtype: 'task_notification', task_id: 't3', status: 'completed' }, known)).toBeNull();
  });

  it('FakeAdapter records a plain session', async () => {
    const fake = new FakeAdapter(() => [{ say: 'hi' }]);
    await fake.startPlain(plain);
    expect(fake.sessions[0]!.plain).toEqual(plain);
  });

  it('turns off what the session unticked through flag settings, and resumes a Claude session as a copy (board 39)', () => {
    const settings = { skillOverrides: { graphify: 'off' as const }, enabledPlugins: { 'superpowers@official': false }, claudeMdExcludes: ['/home/me/.claude/CLAUDE.md'] };
    const o = toPlainClaudeOptions({ ...plain, resumeSessionId: 'c-9', forkSession: true, settings });
    expect(o).toMatchObject({ resume: 'c-9', forkSession: true, settings });
    expect(toPlainClaudeOptions(plain)).not.toHaveProperty('settings');
    expect(toPlainClaudeOptions(plain)).not.toHaveProperty('forkSession');
  });
});

describe('a Claude session to continue (board 39)', () => {
  const msg = (type: 'user' | 'assistant', content: unknown, parent: string | null = null) =>
    ({ type, uuid: 'u', session_id: 's', message: { role: type, content }, parent_tool_use_id: parent, parent_agent_id: null });

  it('keeps the words of both sides and leaves tool calls, reminders and agents\' steps out', () => {
    const messages = [
      msg('user', 'Why does the restore fail?'),
      msg('assistant', [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 't', name: 'Bash', input: {} }]),
      msg('user', [{ type: 'tool_result', tool_use_id: 't', content: 'output' }]),
      msg('user', [{ type: 'text', text: '<system-reminder>be brief</system-reminder>' }]),
      msg('assistant', [{ type: 'text', text: 'inside an agent' }], 'toolu_1'),
      msg('assistant', [{ type: 'text', text: 'The feed needs a token.' }]),
      msg('user', [{ type: 'text', text: '<system-reminder>x</system-reminder>Thanks' }]),
    ];
    expect(historyFrom(messages, 300)).toEqual({
      total: 4,
      messages: [
        { role: 'you', text: 'Why does the restore fail?', at: null }, { role: 'claude', text: 'Let me look.', at: null },
        { role: 'claude', text: 'The feed needs a token.', at: null }, { role: 'you', text: 'Thanks', at: null },
      ],
    });
    expect(historyFrom(messages, 2).messages.map(m => m.text)).toEqual(['The feed needs a token.', 'Thanks']);
  });

  it('lists a session by its title, folder, branch and times', () => {
    expect(claudeSessionRow({ sessionId: 'c-1', summary: 'Fix the export', customTitle: 'Export fix', lastModified: 1797500000000, fileSize: 2048, cwd: '/work/app', gitBranch: 'main', createdAt: 1797400000000 }))
      .toEqual({ provider: 'claude', id: 'c-1', title: 'Export fix', cwd: '/work/app', branch: 'main', lastModified: new Date(1797500000000).toISOString(), size: 2048 });
    expect(claudeSessionRow({ sessionId: 'c-2', summary: 'From the summary', lastModified: 1797500000000 })).toMatchObject({ title: 'From the summary', cwd: null, branch: null, size: null });
  });
});
