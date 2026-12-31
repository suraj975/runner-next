import { describe, it, expect } from 'vitest';
import { RepoProfileSchema, type JobState } from '@runner-next/core';
import { claudeTerminal, uiCheckBrief } from '../src/terminal.js';

describe('the UI check session', () => {
  it('runs on the stored claude.ai sign-in: no long-lived token or API key, but the test login', async () => {
    const { uiCheckEnv } = await import('../src/loop.js');
    const env = uiCheckEnv({ PATH: '/bin', HOME: '/Users/me', CLAUDE_CODE_OAUTH_TOKEN: 'tok', ANTHROPIC_API_KEY: 'key' }, { PREVIEW_LOGIN_EMAIL: 'e' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/Users/me', PREVIEW_LOGIN_EMAIL: 'e' });
  });

  it('is a fresh Claude in Chrome session with only the job tools, the check tool and the login lookup', () => {
    const spec = claudeTerminal({
      job: { id: 'j1', ticketKey: 'ABC-1', config: { subagents: false } } as unknown as JobState, worktree: '/w', profile: RepoProfileSchema.parse({ path: '/r', verify: [{ name: 't', command: 'true' }] }),
      provider: 'claude', access: 'read', model: 'sonnet', sessionId: 'builder-session', writablePaths: [], deniedReadPaths: [], env: { PATH: '/bin' },
      purpose: 'ui_check', cwd: '/jobs/j1/ui-check', uiCheck: { mcpConfigPath: '/jobs/j1/ui-check/mcp.json', brief: 'BRIEF' },
    });
    const flag = (f: string) => spec.args[spec.args.indexOf(f) + 1];
    expect(spec.args).toEqual(expect.arrayContaining(['--chrome', '--strict-mcp-config', '--permission-mode', 'dontAsk']));
    expect(flag('--remote-control')).toBe('ABC-1 UI check');
    expect(flag('--mcp-config')).toBe('/jobs/j1/ui-check/mcp.json');
    expect(flag('--allowedTools')!.split(',')).toEqual(['mcp__runner-next__job_get', 'mcp__runner-next__job_artifact', 'mcp__runner-next__job_submit_ui_check', 'mcp__runner-next__job_ui_check_blocked',
      'mcp__claude-in-chrome', ...(process.platform === 'win32' ? [] : ['Bash(printenv PREVIEW_LOGIN_EMAIL)', 'Bash(printenv PREVIEW_LOGIN_PASSWORD)'])]);
    expect(flag('--disallowedTools')).toBe(process.platform === 'win32' ? 'Edit,Write,NotebookEdit,Bash,PowerShell' : 'Edit,Write,NotebookEdit');
    expect(spec.args).not.toContain('--resume');
    expect(spec.args.at(-1)).toBe('BRIEF');
  });

  it('the brief lists the criteria, keeps the session on the preview, and keeps the login out of its answer', () => {
    const b = uiCheckBrief({ ticketKey: 'ABC-1', jobId: 'j1', testLogin: true, apps: [{ name: 'admin', url: 'http://localhost:5055/en/requests' }], criteria: ['Search needs both dates', 'Reject asks for a reason'] });
    expect(b).toContain('The app for this job is running at http://localhost:5055/en/requests (job id j1)');
    expect(b).toContain('1. Search needs both dates');
    expect(b).toContain('Open only http://localhost:5055;');
    expect(b).not.toMatch(/the app you checked it on/);
    expect(b).toContain('printenv PREVIEW_LOGIN_PASSWORD');
    expect(b).toMatch(/Never write them into your answer/);
    expect(b).toMatch(/job_submit_ui_check once/);
    expect(b).toMatch(/cannot check at all, do not call job_submit_ui_check: call job_ui_check_blocked once/);
    expect(b).toMatch(/chrome_not_connected: you have no Claude in Chrome tools/);
    expect(b).toMatch(/sign_in_needed: .* name its host/);
    expect(b).toMatch(/app_did_not_load: .* wait ten seconds and try once more in a new tab/);
    expect(b).toMatch(/only from what you see in the browser, never from the code/);
    expect(b).toMatch(/about the code itself .* is code_level/);
    expect(b).toMatch(/names any failed criterion/);
  });

  it('with a test login the brief says one is set and that only the two exact commands run', () => {
    const b = uiCheckBrief({ ticketKey: 'ABC-1', jobId: 'j1', testLogin: true, apps: [{ name: 'admin', url: 'http://localhost:5055/' }], criteria: ['c'] });
    expect(b).toMatch(/A test login is set/);
    expect(b).toMatch(/exactly `printenv PREVIEW_LOGIN_EMAIL` and exactly `printenv PREVIEW_LOGIN_PASSWORD`/);
    expect(b).toMatch(/any other shell command is refused/);
    expect(b).toMatch(/sign-in page the app itself sends you to is allowed, also on another host/);
  });

  it('without a test login the brief says so and names no shell command', () => {
    const b = uiCheckBrief({ ticketKey: 'ABC-1', jobId: 'j1', testLogin: false, apps: [{ name: 'admin', url: 'http://localhost:5055/' }], criteria: ['c'] });
    expect(b).toMatch(/No test login is set/);
    expect(b).not.toContain('printenv');
    expect(b).toMatch(/sign_in_needed/);
  });

  it('the brief lists every running app with its name and address, and asks which app each criterion was checked on', () => {
    const b = uiCheckBrief({ ticketKey: 'ABC-1', jobId: 'j1', testLogin: true, criteria: ['Search needs both dates'],
      apps: [{ name: 'admin', url: 'http://localhost:5055/' }, { name: 'portal', url: 'http://localhost:5056/en' }] });
    expect(b).toContain('- admin: http://localhost:5055/');
    expect(b).toContain('- portal: http://localhost:5056/en');
    expect(b).toContain('Open only http://localhost:5055 and http://localhost:5056;');
    expect(b).toMatch(/app \(the name of the app you checked it on\)/);
    expect(b).toContain('url http://localhost:5055/');
  });

  it('in the desktop app\'s browser (plan 53): no --chrome, the browser server\'s tools in place of Claude in Chrome, and no shell command', () => {
    const spec = claudeTerminal({
      job: { id: 'j1', ticketKey: 'ABC-1', config: { subagents: false } } as unknown as JobState, worktree: '/w', profile: RepoProfileSchema.parse({ path: '/r', verify: [{ name: 't', command: 'true' }] }),
      provider: 'claude', access: 'read', model: 'sonnet', sessionId: null, writablePaths: [], deniedReadPaths: [], env: { PATH: '/bin' },
      purpose: 'ui_check', cwd: '/jobs/j1/ui-check', uiCheck: { mcpConfigPath: '/jobs/j1/ui-check/mcp.json', brief: 'BRIEF', browser: 'app' },
    });
    const flag = (f: string) => spec.args[spec.args.indexOf(f) + 1];
    expect(spec.args).not.toContain('--chrome');
    expect(spec.args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--permission-mode', 'dontAsk']));
    expect(flag('--allowedTools')!.split(',')).toEqual(['mcp__runner-next__job_get', 'mcp__runner-next__job_artifact', 'mcp__runner-next__job_submit_ui_check', 'mcp__runner-next__job_ui_check_blocked', 'mcp__browser']);
    expect(flag('--disallowedTools')).toBe(process.platform === 'win32' ? 'Edit,Write,NotebookEdit,Bash,PowerShell' : 'Edit,Write,NotebookEdit');
  });

  // The browser server saves a screenshot and answers with its path; a session that tried to look at one was refused.
  it('in the desktop app\'s browser the session may read its own screenshots, and nothing beside them', () => {
    const req = (browser: 'app' | 'chrome') => claudeTerminal({
      job: { id: 'j1', ticketKey: 'ABC-1', config: { subagents: false } } as unknown as JobState, worktree: '/w', profile: RepoProfileSchema.parse({ path: '/r', verify: [{ name: 't', command: 'true' }] }),
      provider: 'claude', access: 'read', model: 'sonnet', sessionId: null, writablePaths: [], deniedReadPaths: [], env: { PATH: '/bin' },
      purpose: 'ui_check', cwd: '/jobs/j1/ui-check', uiCheck: { mcpConfigPath: '/jobs/j1/ui-check/mcp.json', brief: 'BRIEF', browser, shotsDir: '/jobs/j1/ui-check/shots' },
    });
    const allowed = (spec: { args: string[] }) => spec.args[spec.args.indexOf('--allowedTools') + 1]!.split(',');
    expect(allowed(req('app')).at(-1)).toBe('Read(//jobs/j1/ui-check/shots/**)');
    expect(allowed(req('chrome')).filter(t => t.startsWith('Read('))).toEqual([]);
    const brief = uiCheckBrief({ ticketKey: 'ABC-1', jobId: 'j1', testLogin: true, browser: 'app', apps: [{ name: 'admin', url: 'http://localhost:5055/' }], criteria: ['c'] });
    expect(brief).toMatch(/Read the saved file when you need to see how the page looks/);
  });

  it('the brief for the desktop app\'s browser: its own tab, the login by name, screenshots by the browser tool, and its own source', () => {
    const b = uiCheckBrief({ ticketKey: 'ABC-1', jobId: 'j1', testLogin: true, browser: 'app', apps: [{ name: 'admin', url: 'http://localhost:5055/' }], criteria: ['Search needs both dates'] });
    expect(b).toMatch(/Use the browser tools\. A tab is open for you in the operator's app browser: open pages in it with navigate_page/);
    expect(b).toContain('Open only http://localhost:5055;');
    expect(b).not.toMatch(/Claude in Chrome|printenv|save_to_disk/);
    expect(b).toMatch(/type PREVIEW_LOGIN_EMAIL .* and PREVIEW_LOGIN_PASSWORD .* exactly those words: the browser fills in the real values/);
    expect(b).toMatch(/take one screenshot with take_screenshot and give the saved path/);
    expect(b).toMatch(/A download needs no dialog: the file saves by itself .* "Downloaded: /);
    expect(uiCheckBrief({ ticketKey: 'ABC-1', jobId: 'j1', testLogin: true, apps: [{ name: 'admin', url: 'http://localhost:5055/' }], criteria: ['x'] })).not.toMatch(/A download needs no dialog/);
    expect(b).toMatch(/chrome_not_connected: you have no browser tools/);
    // The board in a web browser reads "sign in to the app in Chrome"; the detail has to say which browser it was.
    expect(b).toMatch(/sign_in_needed: a sign-in page you cannot pass; name its host in the detail and say that the app browser is not signed in there/);
    expect(b).toContain('source "app-browser"');
    expect(uiCheckBrief({ ticketKey: 'ABC-1', jobId: 'j1', testLogin: false, browser: 'app', apps: [{ name: 'admin', url: 'http://localhost:5055/' }], criteria: ['c'] })).toMatch(/No test login is set/);
  });

  it('in the app browser the session waits for the page to settle, never for made-up text (plan 79)', () => {
    const a = { ticketKey: 'ABC-1', jobId: 'j1', testLogin: true, apps: [{ name: 'admin', url: 'http://localhost:5055/' }], criteria: ['c'] };
    expect(uiCheckBrief({ ...a, browser: 'app' })).toMatch(/call wait_until_settled before you look.*[Nn]ever wait for made-up text/);
    expect(uiCheckBrief(a)).not.toContain('wait_until_settled');
  });

  it('a check after a change is told what the last one could not reach and why, and checks the rest again (plan 79)', () => {
    const a = { ticketKey: 'ABC-1', jobId: 'j1', testLogin: true, apps: [{ name: 'admin', url: 'http://localhost:5055/' }], criteria: ['The pop-up fades', 'Search needs both dates', 'Nothing else changed'] };
    const previous = JSON.stringify({ commit: 'abcdef1234', criteria: [
      { criterion: 'The pop-up fades', status: 'not_checked', observed: 'The fade is too short\nto capture.' },
      { criterion: 'Search needs both dates', status: 'passed', observed: 'ok' },
      { criterion: 'A criterion the plan no longer has', status: 'not_checked', observed: 'gone' },
    ] });
    const b = uiCheckBrief({ ...a, round: { request: null, previous, changedFiles: ['src/Table.tsx'] } });
    expect(b).toMatch(/last browser check \(commit abcdef1\) could not check these/);
    expect(b).toContain('- The pop-up fades (The fade is too short to capture.)');
    expect(b).not.toContain('A criterion the plan no longer has');
    expect(b).toContain('Files changed since then: src/Table.tsx');
    expect(b).toMatch(/Check every other criterion again, also one that passed/);
    expect(b).not.toContain('Search needs both dates (');
    const none = JSON.stringify({ commit: 'abcdef1234', criteria: [{ criterion: 'Search needs both dates', status: 'passed', observed: 'ok' }] });
    expect(uiCheckBrief({ ...a, round: { request: null, previous: none, changedFiles: [] } })).toBe(uiCheckBrief(a));
    expect(uiCheckBrief({ ...a, round: null })).toBe(uiCheckBrief(a));
  });
});
