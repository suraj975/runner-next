import { describe, it, expect } from 'vitest';
import { taskEvent, toPlainClaudeOptions } from '../src/claude.js';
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
});
