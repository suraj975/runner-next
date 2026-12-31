import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as pty from 'node-pty';
import WebSocket from 'ws';
import { claudeCommand, codexMcpArgs, codexPermissionArgs, parseCodexModel, savedCost, toClaudeCliArgs } from '@runner-next/providers';
import { isMaker, type JobState, type ProviderName, type RepoProfile } from '@runner-next/core';
import type { ControlPlaneClient } from './client.js';
import type { RunnerConfig } from './config.js';
import { encodeHookConfig } from './policy-hook.js';
import { win } from './windows/load.js';
import { DESIGN_CRITERION, designGuide } from './design-check.js';
import { WAIT_FOR_PAGE } from './browser-mcp.js';
import type { PhaseContext } from './prompts.js';
import { wordsForCheck, type OperatorWords } from './operator-words.js';

export interface TerminalSpec { file: string; args: string[]; env: Record<string, string> }

export interface TerminalRequest {
  /** The agent that owns the session; its own CLI opens it. */
  provider: ProviderName;
  job: JobState; worktree: string; profile: RepoProfile; access: 'read' | 'write'; model: string;
  sessionId: string | null; writablePaths: string[]; deniedReadPaths: string[]; env: Record<string, string>;
  /** The domains the session's sandbox may reach: the job's effective list when the terminal opens. */
  allowedDomains: string[];
  /** `ui_check`: a fresh Claude session that checks the preview in the operator's Chrome, not the job's session; `browser_question`: one that answers a phase's question there (plan 52). */
  purpose?: 'session' | 'ui_check' | 'browser_question';
  /** The id a fresh browser session of Claude Code gets, by which its cost is found after it (plan 80). */
  newSessionId?: string;
  /** Where the process starts; the worktree unless set. */
  cwd?: string;
  /** `readDir`: the job's attachments folder, which the session may read for the design images. `browser`: the operator's Chrome, or a tab of the desktop app's browser through the `browser` MCP server (plan 53). */
  /** `shotsDir`: where the app browser's screenshots are saved; the session may read them, since that browser's tool answers with a path and no image. */
  uiCheck?: { mcpConfigPath: string; brief: string; readDir?: string; browser?: SessionBrowser; shotsDir?: string };
}

export type SessionBrowser = 'chrome' | 'app';

/** In Chrome the session reads the test login itself; in the app browser the proxy fills it in, so no shell command is allowed. */
const BROWSER_TOOLS: Record<SessionBrowser, string[]> = {
  chrome: ['mcp__claude-in-chrome', 'Bash(printenv PREVIEW_LOGIN_EMAIL)', 'Bash(printenv PREVIEW_LOGIN_PASSWORD)'],
  app: ['mcp__browser'],
};

function browserPermissions(c: NonNullable<TerminalRequest['uiCheck']>, tools: string[]): string[] {
  const browser = c.browser ?? 'chrome';
  const dirs = [c.readDir, browser === 'app' ? c.shotsDir : undefined].filter((d): d is string => !!d);
  const windows = win();
  const allowed = [...tools, ...BROWSER_TOOLS[browser].filter(t => !windows || !t.startsWith('Bash('))];
  for (const dir of dirs) {
    const path = windows ? dir.replaceAll('\\', '/').replace(/^([a-z]):/i, '/$1') : dir;
    allowed.push(`Read(/${path}/**)`);
  }
  const args = ['--permission-mode', 'dontAsk', '--allowedTools', allowed.join(','), '--disallowedTools',
    windows ? 'Edit,Write,NotebookEdit,Bash,PowerShell' : 'Edit,Write,NotebookEdit'];
  if (windows) {
    args.push('--tools', dirs.length ? 'Read' : '');
    if (dirs.length) {
      const script = fileURLToPath(new URL('./windows/browser-read.js', import.meta.url));
      const command = [process.execPath, script].map(p => JSON.stringify(p.replaceAll('\\', '/'))).join(' ')
        + ' ' + Buffer.from(JSON.stringify(dirs)).toString('base64url');
      args.push('--settings', JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command }] }] } }));
    }
  }
  return args;
}

const CHECK_ROLE = 'You are checking a running app against acceptance criteria for Runner Next. You never change code. You report through job_submit_ui_check, or through job_ui_check_blocked when you cannot check.';
const QUESTION_ROLE = 'You open a page in the browser for Runner Next and do what one question asks of it: look, or act as a person using the page would. You answer through job_answer_browser_question, or job_browser_question_blocked when you cannot.';

const UI_CHECK_TOOLS = ['mcp__runner-next__job_get', 'mcp__runner-next__job_artifact', 'mcp__runner-next__job_submit_ui_check', 'mcp__runner-next__job_ui_check_blocked'];

/** How a session in the app browser signs in: by the login's names, which the proxy replaces. */
export const APP_BROWSER_LOGIN = 'A test login is set. If the page asks you to sign in, type PREVIEW_LOGIN_EMAIL into the email or user field and PREVIEW_LOGIN_PASSWORD into the password field, '
  + 'exactly those words: the browser fills in the real values. Never ask for them or write them anywhere. A login that is refused is sign_in_needed.';

/** What a session in the app browser is told about downloads: the app saves them itself, and the proxy names each one. */
export const APP_BROWSER_DOWNLOADS = 'A download needs no dialog: the file saves by itself into your own folder, and the answer to your next browser call names it in a line that starts "Downloaded: " with its size and path. '
  + 'If no such line comes, take a snapshot and look once more before you call the download failed. You may Read the saved file.';

/** What the UI check session is told: the criteria, every running preview by name and address, how to log in, and how to report. */
export function uiCheckBrief(a: { ticketKey: string; jobId: string; apps: Array<{ name: string; url: string }>; criteria: string[]; testLogin: boolean; designImages?: string[]; browser?: SessionBrowser; /** The last check of the job and what changed since (plan 79). */ round?: PhaseContext['uiCheckRound']; words?: OperatorWords[] }): string {
  const design = a.designImages?.length ? a.designImages : null;
  const criteria = [...a.criteria, ...(design ? [DESIGN_CRITERION] : [])];
  const app = a.browser === 'app';
  const shots = app
    ? 'For each criterion you could see, take one screenshot with take_screenshot and give the saved path the tool returns in that criterion\'s screenshots; send no image bytes. Read the saved file when you need to see how the page looks.'
    : 'For each criterion you could see, take one screenshot with save_to_disk true and give the saved path the tool returns in that criterion\'s screenshots; send no image bytes.';
  const several = a.apps.length > 1;
  const origins = [...new Set(a.apps.map(p => new URL(p.url).origin))];
  const words = wordsForCheck(a.words ?? []);
  return [
    ...(several
      ? [`Check ticket ${a.ticketKey} in the browser. This job's apps are running (job id ${a.jobId}):`, ...a.apps.map(p => `- ${p.name}: ${p.url}`), 'Check each criterion on the app it belongs to.']
      : [`Check ticket ${a.ticketKey} in the browser. The app for this job is running at ${a.apps[0]!.url} (job id ${a.jobId}).`]),
    '',
    'Acceptance criteria to check:',
    ...criteria.map((c, i) => `${i + 1}. ${c}`),
    '',
    ...(design ? [designGuide(design), `Read the ticket with job_artifact (jobId ${a.jobId}, kind ticket_context) to know what each image is for.`, ''] : []),
    ...notReachedBrief(criteria, a.round),
    ...(words ? [words, ''] : []),
    'How:',
    app
      ? `- Use the browser tools. A tab is open for you in the operator's app browser: open pages in it with navigate_page. Open only ${origins.join(' and ')}; do not visit any other site.`
      : `- Use Claude in Chrome. Open only ${origins.join(' and ')}; do not visit any other site.`,
    ...(app ? [`- ${WAIT_FOR_PAGE}`, `- ${APP_BROWSER_DOWNLOADS}`] : []),
    '- If you cannot check at all, do not call job_submit_ui_check: call job_ui_check_blocked once with jobId, a reason and one line of detail, then stop. The reasons:',
    app ? '  chrome_not_connected: you have no browser tools, or they answer that the tab is gone.' : '  chrome_not_connected: you have no Claude in Chrome tools, or no browser is connected.',
    app ? '  sign_in_needed: a sign-in page you cannot pass; name its host in the detail and say that the app browser is not signed in there.' : '  sign_in_needed: a sign-in page you cannot pass; name its host in the detail.',
    app ? '  app_did_not_load: the app\'s page stays blank or shows an error. First wait ten seconds and open it once more.' : '  app_did_not_load: the app\'s page stays blank or shows an error. First wait ten seconds and try once more in a new tab.',
    '- Judge each criterion only from what you see in the browser, never from the code or the diff.',
    '- A criterion about the code itself (which component or import is used, which files changed, how text is written in source) is code_level: the reviewer checks it. Do not mark it not_checked.',
    '- not_checked is only for something a user could see that you could not reach (a page that would not load, a role you could not sign in as). Say why.',
    '- failed means you saw the app behave differently from the criterion; say exactly what you saw instead.',
    !a.testLogin ? '- No test login is set on this runner. If the app asks you to sign in, that is sign_in_needed.'
      : app ? `- ${APP_BROWSER_LOGIN} The sign-in page the app itself sends you to is allowed, also on another host; type the login only there.`
      : '- A test login is set. If the app asks you to sign in, read it by running exactly `printenv PREVIEW_LOGIN_EMAIL` and exactly `printenv PREVIEW_LOGIN_PASSWORD`, each as its own command; any other shell command is refused. The sign-in page the app itself sends you to is allowed, also on another host; type the login only there. Never write them into your answer. A login that is refused is sign_in_needed.',
    '- For each criterion, do what a user would do to see it, and note exactly what you observed.',
    `- When done, call job_submit_ui_check once with jobId, url${several ? ` ${a.apps[0]!.url}` : ''}, source "${app ? 'app-browser' : 'claude-in-chrome'}", one entry per criterion in the order above`,
    `  (status passed, failed, not_checked or code_level, what you observed${several ? ', and app (the name of the app you checked it on)' : ''}), and a one-line summary that names any failed criterion. ${shots}`,
    '- Do not change any code. Then tell the operator you are finished.',
  ].join('\n');
}

/** What the last check of this job could not reach, so this one does not spend its time on the same (plan 79). */
function notReachedBrief(criteria: string[], round: PhaseContext['uiCheckRound'] | undefined): string[] {
  if (!round?.previous) return [];
  const last = JSON.parse(round.previous) as { commit: string; criteria: Array<{ criterion: string; status: string; observed: string }> };
  const missed = last.criteria.filter(c => c.status === 'not_checked' && criteria.includes(c.criterion));
  if (missed.length === 0) return [];
  return [
    `The last browser check (commit ${last.commit.slice(0, 7)}) could not check these, for the reason in brackets:`,
    ...missed.map(c => `- ${c.criterion} (${c.observed.replace(/\s+/g, ' ').trim()})`),
    `Files changed since then: ${round.changedFiles.join(', ') || 'none'}`,
    'Do not try one of these again when its reason still holds: report it not_checked with that reason. Try it when the reason was of the moment (a page that did not load, a sign-in, data that was missing), when a changed file bears on it, or when it was left out because the operator asked. '
      + 'Check every other criterion again, also one that passed.',
    '',
  ];
}

/** Another maker's session has no claude.ai sign-in, which a remote-controlled one needs. */
const remote = (r: TerminalRequest, name: string): string[] => isMaker(r.provider) ? [] : ['--remote-control', name];

const sessionId = (r: TerminalRequest): string[] => r.newSessionId ? ['--session-id', r.newSessionId] : [];

/** A fresh Claude session in the operator's Chrome or the app browser, allowed only the job's read tools, the check tool and the browser. */
export function claudeUiCheck(r: TerminalRequest): TerminalSpec {
  if (!r.uiCheck) throw new Error('a UI check session needs its MCP config and brief');
  const browser = r.uiCheck.browser ?? 'chrome';
  return {
    file: claudeCommand(r.env, process.platform),
    args: [
      '--setting-sources', '', '--strict-mcp-config', '--mcp-config', r.uiCheck.mcpConfigPath,
      ...(browser === 'chrome' ? ['--chrome'] : []), ...remote(r, `${r.job.ticketKey} UI check`),
      ...sessionId(r), ...browserPermissions(r.uiCheck, UI_CHECK_TOOLS),
      '--model', r.model,
      '--append-system-prompt', CHECK_ROLE,
      r.uiCheck.brief,
    ],
    env: win()?.withoutSecrets(r.env) ?? r.env,
  };
}

const BROWSER_QUESTION_TOOLS = ['mcp__runner-next__job_get', 'mcp__runner-next__job_artifact', 'mcp__runner-next__job_answer_browser_question', 'mcp__runner-next__job_browser_question_blocked'];

/** A fresh Claude session in the operator's Chrome or the app browser that looks at or acts on one page for a phase and answers through its two tools. */
export function claudeBrowserQuestion(r: TerminalRequest): TerminalSpec {
  if (!r.uiCheck) throw new Error('a Chrome question session needs its MCP config and brief');
  const browser = r.uiCheck.browser ?? 'chrome';
  return {
    file: claudeCommand(r.env, process.platform),
    args: [
      '--setting-sources', '', '--strict-mcp-config', '--mcp-config', r.uiCheck.mcpConfigPath,
      ...(browser === 'chrome' ? ['--chrome', ...remote(r, `${r.job.ticketKey} Chrome question`)] : remote(r, `${r.job.ticketKey} browser question`)),
      ...sessionId(r), ...browserPermissions(r.uiCheck, BROWSER_QUESTION_TOOLS),
      '--model', r.model,
      '--append-system-prompt', QUESTION_ROLE,
      r.uiCheck.brief,
    ],
    env: win()?.withoutSecrets(r.env) ?? r.env,
  };
}

const CHECK_TOKEN = 'RUNNER_NEXT_CHECK_TOKEN';
/** What Codex has besides the browser that this work does not need. Its picture viewer stays: it is how it sees a saved screenshot. */
const CODEX_OFF = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'image_generation'];

/**
 * The same work by Codex in the app browser (plan 73): `codex exec`, which asks nothing and ends when it is done. The
 * job's key goes in the environment, not in the arguments, where every program on the computer could read it.
 */
export function codexBrowser(r: TerminalRequest): TerminalSpec {
  if (!r.uiCheck) throw new Error('a browser session needs its MCP config and brief');
  const { model, effort } = parseCodexModel(r.model);
  const { mcpServers } = JSON.parse(readFileSync(r.uiCheck.mcpConfigPath, 'utf8')) as { mcpServers: { 'runner-next': { url: string; headers: { Authorization: string } }; browser: { command: string; args: string[] } } };
  const [role, tools] = r.purpose === 'ui_check' ? [CHECK_ROLE, UI_CHECK_TOOLS] as const : [QUESTION_ROLE, BROWSER_QUESTION_TOOLS] as const;
  return {
    file: 'codex',
    args: [
      'exec', '--skip-git-repo-check', '--ephemeral', '--no-subagents', '--web-search', 'disabled', ...CODEX_OFF.flatMap(f => ['--disable', f]),
      ...codexPermissionArgs({ access: 'read', writablePaths: [], deniedReadPaths: r.deniedReadPaths, allowedDomains: [] }), '-c', 'approval_policy="never"',
      ...codexMcpArgs([
        { name: 'runner-next', url: mcpServers['runner-next'].url, enabledTools: tools.map(t => t.replace('mcp__runner-next__', '')) },
        { name: 'browser', ...mcpServers.browser },
      ]),
      '-c', `mcp_servers.runner-next.bearer_token_env_var="${CHECK_TOKEN}"`,
      '-c', `developer_instructions=${JSON.stringify(`${role} To see a screenshot you saved, open it with view_image.`)}`,
      ...(effort ? ['--effort', effort] : []), ...(model ? ['--model', model] : []),
      '--cd', r.cwd ?? r.worktree, r.uiCheck.brief,
    ],
    env: { ...r.env, [CHECK_TOKEN]: mcpServers['runner-next'].headers.Authorization.replace(/^Bearer /, '') },
  };
}

/** The session for a browser check or a browser question, by the agent that does it. */
export function browserTerminal(r: TerminalRequest): TerminalSpec {
  return r.provider === 'codex' ? codexBrowser(r) : claudeTerminal(r);
}

const HOOK_SCRIPT = fileURLToPath(new URL('./policy-hook.js', import.meta.url));

/** The job's own agent session in an interactive `claude`, under the same sandbox and tool policy. */
function operatorNote(r: TerminalRequest): string {
  return `The operator has attached to this session in a terminal for ticket ${r.job.ticketKey}. `
    + `Access: ${r.access === 'write' ? 'you may edit files in the working directory' : 'read-only'}. Work with the operator; `
    + 'when they detach, Runner Next continues the phase in this same conversation. Never commit or push.';
}

/** The terminal for the agent that owns the job's session. */
export function agentTerminal(r: TerminalRequest): TerminalSpec {
  win()?.refuseTerminal();
  return r.provider === 'codex' ? codexTerminal(r) : claudeTerminal(r);
}

/**
 * `codex resume <thread>` in the worktree, under the phase's permission profile (reads except the denied paths, writes
 * only in a paused write phase, the network only to the job's allowed domains) and never asking to run outside it. `CODEX_HOME` comes with `env`.
 */
export function codexTerminal(r: TerminalRequest): TerminalSpec {
  const { model, effort } = parseCodexModel(r.model);
  return {
    file: 'codex',
    args: [
      ...(r.sessionId ? ['resume', r.sessionId] : []),
      ...codexPermissionArgs({ access: r.access, writablePaths: r.writablePaths, deniedReadPaths: r.deniedReadPaths, allowedDomains: r.allowedDomains }),
      '-c', `developer_instructions=${JSON.stringify(operatorNote(r))}`,
      ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
      ...(model ? ['--model', model] : []),
      '--cd', r.worktree, '--ask-for-approval', 'never',
    ],
    env: r.env,
  };
}

export function claudeTerminal(r: TerminalRequest): TerminalSpec {
  if (r.purpose === 'ui_check') return claudeUiCheck(r);
  if (r.purpose === 'browser_question') return claudeBrowserQuestion(r);
  const hook = `${JSON.stringify(process.execPath)} ${JSON.stringify(HOOK_SCRIPT)} ${encodeHookConfig({ access: r.access, worktree: r.worktree, forbiddenPaths: r.profile.forbiddenPaths, deniedReadPaths: r.deniedReadPaths })}`;
  return {
    file: 'claude',
    args: toClaudeCliArgs({
      access: r.access, writablePaths: r.writablePaths, deniedReadPaths: r.deniedReadPaths,
      allowedDomains: r.allowedDomains, excludedCommands: r.profile.sandbox.excludedCommands,
      subagents: r.job.config.subagents, model: r.model, resumeSessionId: r.sessionId,
      appendSystemPrompt: operatorNote(r),
    }, hook),
    env: r.env,
  };
}

/** `stalled`: silent for `idleMs`; `not_started`: nothing at all printed within `startMs`. */
export type TerminalEnd = 'detached' | 'exited' | 'stalled' | 'not_started';

/** How long a Claude session the runner opens by itself may take to print its first line. */
export const START_LIMIT_MS = 2 * 60_000;

export interface TerminalDeps {
  cfg: RunnerConfig;
  client: ControlPlaneClient;
  spec: (r: TerminalRequest) => TerminalSpec;
  log: (line: string) => void;
  signal?: AbortSignal;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * A resize to the same size does not reach the program, so the terminal is made one row smaller and then restored:
 * two real size changes, after which a full-screen program repaints its whole screen for a page that just joined.
 */
export function redraw(term: { cols: number; rows: number; resize(cols: number, rows: number): void }, ms = 60): void {
  const { cols, rows } = term;
  term.resize(cols, Math.max(5, rows - 1));
  setTimeout(() => term.resize(cols, rows), ms);
}

/**
 * Runs the attached terminal until the operator detaches (the job's `terminal` clears) or exits the CLI,
 * relaying it through the control plane, which accepts keys only from the attached operator.
 * With `idleMs`, a terminal that writes nothing for that long is ended as `stalled`.
 */
export async function runTerminal(d: TerminalDeps, r: TerminalRequest & { generation: number; idleMs?: number; startMs?: number }): Promise<TerminalEnd> {
  const newSessionId = r.uiCheck && r.provider !== 'codex' ? randomUUID() : undefined;
  const spec = d.spec(newSessionId ? { ...r, newSessionId } : r);
  const spawnTerminal = win()?.spawnTerminal ?? pty.spawn;
  const term = spawnTerminal(spec.file, spec.args, { name: 'xterm-256color', cols: 120, rows: 32, cwd: r.cwd ?? r.worktree, env: spec.env });
  let exited: number | null = null;
  const exit = new Promise<void>(resolve => term.onExit(e => { exited = e.exitCode; resolve(); }));
  const pending: string[] = [];
  let ws: WebSocket | null = null;
  const url = `${d.cfg.controlPlaneUrl.replace(/^http/, 'ws')}/runner/jobs/${r.job.id}/terminal?generation=${r.generation}&agent=${r.provider}`;
  const connect = () => {
    const sock = new WebSocket(url, { headers: { authorization: `Bearer ${d.cfg.token}` } });
    sock.on('open', () => { for (const chunk of pending.splice(0)) sock.send(JSON.stringify({ t: 'o', d: chunk })); });
    sock.on('message', raw => {
      try {
        const f = JSON.parse(String(raw)) as { t: string; d?: string; cols?: number; rows?: number };
        if (f.t === 'i' && typeof f.d === 'string') term.write(f.d);
        else if (f.t === 'r' && f.cols && f.rows) term.resize(Math.max(20, f.cols), Math.max(5, f.rows));
        else if (f.t === 'redraw' && exited === null) redraw(term);
      } catch {
        // not a frame
      }
    });
    sock.on('error', e => d.log(`job ${r.job.id}: terminal relay: ${e.message}`));
    ws = sock;
  };
  const out = (chunk: string) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'o', d: chunk }));
    else pending.push(chunk);
  };
  let lastOutput = Date.now();
  let printed = false;
  term.onData(chunk => { lastOutput = Date.now(); printed = true; out(chunk); });
  connect();
  d.log(`job ${r.job.id}: terminal attached by ${r.job.terminal?.by ?? '?'} (${spec.file})`);

  let result: TerminalEnd = 'detached';
  for (;;) {
    await Promise.race([exit, sleep(Math.max(20, d.cfg.pollSeconds * 1000))]);
    if (exited !== null) {
      result = 'exited';
      break;
    }
    if (d.signal?.aborted) break;
    if (r.startMs && !printed && Date.now() - lastOutput >= r.startMs) {
      result = 'not_started';
      break;
    }
    if (r.idleMs && Date.now() - lastOutput >= r.idleMs) {
      result = 'stalled';
      break;
    }
    const job = await d.client.inbox(r.job.id, r.generation).then(i => i.job, () => null);
    if (job && (!job.terminal || job.status === 'cancelled')) break;
    const sock = ws as WebSocket | null;
    if (sock && (sock.readyState === WebSocket.CLOSED)) connect();
  }
  if (exited === null) {
    term.kill();
    await Promise.race([exit, sleep(5000)]);
  }
  const sock = ws as WebSocket | null;
  if (sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ t: 'exit', code: exited ?? 0 }));
  sock?.close();
  if (result === 'exited') {
    await d.client.report(r.job.id, r.generation, null, [{ type: 'terminal.detached', reason: 'exited' }]).catch(() => {});
  }
  d.log(`job ${r.job.id}: terminal ${result}`);
  if (newSessionId) await recordCost(d, r, newSessionId, spec.env);
  return result;
}

/** What a browser session cost, as Claude Code saved it when it ended; for another maker's model that price is a guess, as in a phase. */
async function recordCost(d: TerminalDeps, r: TerminalRequest & { generation: number }, sessionId: string, env: Record<string, string>): Promise<void> {
  const saved = savedCost(sessionId, env);
  if (!saved) return d.log(`job ${r.job.id}: the browser session ${sessionId} left no cost`);
  const priced = r.provider === 'claude';
  await d.client.report(r.job.id, r.generation, null, [{
    type: 'cost.recorded', stage: 'ui_check', provider: r.provider, model: r.model, usd: priced ? saved.usd : 0, source: priced ? 'reported' : 'estimated',
    inputTokens: saved.inputTokens, outputTokens: saved.outputTokens, cachedTokens: saved.cachedTokens,
  }]).catch(e => d.log(`job ${r.job.id}: the browser session's cost was not recorded: ${e instanceof Error ? e.message : String(e)}`));
}
