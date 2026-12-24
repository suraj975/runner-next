import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { RepoProfileSchema, type ConnectedMaker, type JobState } from '@runner-next/core';
import { FakeAdapter } from '@runner-next/providers';
import { browserAgent } from '../src/browser-agent.js';
import { browserTerminal, type TerminalRequest } from '../src/terminal.js';

const job = (config: Record<string, unknown>) => ({ id: 'j1', ticketKey: 'ABC-1', repoId: 'repo-1', templateId: 'standard-ui', config: { provider: 'claude', model: 'opus', reviewProvider: 'same', phaseModels: {}, subagents: false, ...config } }) as unknown as JobState;
const adapters = Object.fromEntries(['claude', 'codex', 'deepseek'].map(n => [n, new FakeAdapter(() => [], { name: n })]));
const maker: ConnectedMaker = { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://maker.example', secret: null, models: [{ id: 'blind', label: 'Blind', images: false }, { id: 'sees[1m]', label: 'Sees', images: true }], repoIds: ['repo-1'], updatedAt: '' };
const at = (app: boolean, over: Partial<ConnectedMaker> = {}) => ({ app, adapters, makers: new Map([['deepseek', { ...maker, ...over }]]), platform: 'darwin' as const });

describe('who looks in the browser (plan 73)', () => {
  it('is the agent chosen for the browser check step, in the app browser', () => {
    expect(browserAgent(job({ phaseModels: { ui_check: 'codex:gpt-6.3-astra:high' } }), at(true))).toEqual({ provider: 'codex', model: 'gpt-6.3-astra:high' });
    expect(browserAgent(job({ provider: 'codex', model: 'gpt-6.3-astra' }), at(true))).toEqual({ provider: 'codex', model: 'gpt-6.3-astra' });
    expect(browserAgent(job({ phaseModels: { ui_check: 'deepseek:sees[1m]' } }), at(true))).toEqual({ provider: 'deepseek', model: 'sees[1m]' });
  });

  it('is always Claude in the person\'s own Chrome, on the job\'s Claude model or its default', () => {
    expect(browserAgent(job({ phaseModels: { ui_check: 'codex:gpt-6.3-astra' } }), at(false))).toEqual({ provider: 'claude', model: 'opus' });
    expect(browserAgent(job({ provider: 'codex', model: 'gpt-6.3-astra' }), at(false))).toEqual({ provider: 'claude', model: '' });
  });

  it('is Claude when the chosen one cannot: no pictures, the project unticked, not on this runner, or Codex on Windows', () => {
    expect(browserAgent(job({ provider: 'deepseek', model: 'blind' }), at(true)).provider).toBe('claude');
    expect(browserAgent(job({ provider: 'deepseek', model: 'sees[1m]' }), at(true, { repoIds: [] })).provider).toBe('claude');
    const codex = job({ provider: 'codex', model: 'gpt-6.3-astra' });
    expect(browserAgent(codex, { ...at(true), adapters: { claude: adapters.claude! } }).provider).toBe('claude');
    expect(browserAgent(codex, { ...at(true), platform: 'win32' }).provider).toBe('claude');
  });
});

describe('the browser session of each agent (plan 73)', () => {
  const mcpConfigPath = join(mkdtempSync(join(tmpdir(), 'ba-')), 'mcp.json');
  writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: {
    'runner-next': { type: 'http', url: 'http://cp/mcp', headers: { Authorization: 'Bearer rn_j_made_up' } }, browser: { command: 'node', args: ['proxy.js', '--attach', 'm-1'] },
  } }));
  const request = (over: Partial<TerminalRequest>): TerminalRequest => ({
    job: job({}), worktree: '/w', profile: RepoProfileSchema.parse({ path: '/r', verify: [{ name: 't', command: 'true' }] }), provider: 'codex', access: 'read', model: 'gpt-6.3-astra:high',
    sessionId: null, writablePaths: [], deniedReadPaths: ['/secret-place'], allowedDomains: [], env: { PATH: '/bin' }, purpose: 'ui_check', cwd: '/ws', uiCheck: { mcpConfigPath, brief: 'BRIEF', browser: 'app', shotsDir: '/shots' }, ...over,
  });

  it('Codex: no shell, only the browser and the check\'s tools, and the job\'s key in the environment alone', () => {
    const spec = browserTerminal(request({}));
    const line = spec.args.join(' ');
    expect([spec.file, spec.args[0], spec.args.at(-1)]).toEqual(['codex', 'exec', 'BRIEF']);
    for (const off of ['shell_tool', 'unified_exec', 'apps', 'plugins']) expect(line).toContain(`--disable ${off}`);
    expect(line).toContain('--model gpt-6.3-astra');
    expect(line).toContain('--effort high');
    expect(line).toContain('"/secret-place" = "none"');
    expect(line).toContain('mcp_servers.runner-next.enabled_tools=["job_get", "job_artifact", "job_submit_ui_check", "job_ui_check_blocked"]');
    expect(line).toContain('mcp_servers.browser.args=["proxy.js", "--attach", "m-1"]');
    expect(line).not.toContain('rn_j_made_up');
    expect(spec.env.RUNNER_NEXT_CHECK_TOKEN).toBe('rn_j_made_up');
    expect(browserTerminal(request({ purpose: 'browser_question' })).args.join(' ')).toContain('"job_answer_browser_question", "job_browser_question_blocked"]');
  });

  it('another maker\'s model: Claude Code without remote control, which needs a claude.ai sign-in', () => {
    const spec = browserTerminal(request({ provider: 'deepseek', model: 'sees[1m]' }));
    expect(spec.file).toBe('claude');
    expect(spec.args).not.toContain('--remote-control');
    expect(browserTerminal(request({ provider: 'claude', model: 'opus' })).args).toContain('--remote-control');
  });
});
