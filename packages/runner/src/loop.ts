import { takeCodexUpdates } from './codex-update.js';
import { browserAgent } from './browser-agent.js';
import { followMakers, makerAdapter, makerProblem, type Makers } from './makers.js';
import { defaultAtSignIn, desktopState, takeDesktopRequests, type DesktopHost, type DesktopState } from './desktop.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { type AgentAccount, agentFor, isMaker, type ConnectedMaker, awaitsOperatorCheck, getPhase, templateFor, providersFor, resolveEnvironment, sessionPlan, touchedApps, type JobId, type JobState, type PhaseAgent, type PhaseRunId, type PortHolder, type ProviderName, type EnvironmentApp, type RepoProfile } from '@runner-next/core';
import type { ModelInfo, ProviderAdapter } from '@runner-next/providers';
import { readClaudeSetup } from './claude-setup.js';
import type { SessionWorkerDeps } from './sessions.js';
import { StaleLeaseError, type Claim, type ControlPlaneClient, type Inbox } from './client.js';
import { codexHome, type RunnerConfig } from './config.js';
import type { run as runFn } from './exec.js';
import { runPreflight } from './preflight.js';
import { initWindows } from './windows/load.js';
import { branchName, changedFiles, createWorktree, diffText, ensureBranch, fileAt, fileDiffs, resolveBase } from './git.js';
import { acquireLock, LockHeldError } from './lock.js';
import { answerFromRecord, answerWithoutAgent, runAgentPhase, runDiscussionTurn, type LiveSession, type AgentPhaseDeps } from './agent-phase.js';
import type { PhaseContext } from './prompts.js';
import { checkItem, fingerprint, notStartedDetail, runVerification, verificationSummary, verifiedCommitDrift } from './verify.js';
import { pullRequestBody, pullRequestTitle, ticketKeys, replyToPrComments, runPush, type CodeHost } from './push.js';
import type { Skill } from './skills.js';
import { attachmentsDir, ensureAttachments, fetchMessageFiles, savedAttachments, type DownloadOutcome } from './attachments.js';
import { designImages } from './design-check.js';
import { runInstall } from './install-packages.js';
import { repoWebOf } from './code-hosts.js';
import { buildHandoff } from './handoff.js';
import { CLEANUP_EVERY_MS, cleanupWorktrees, everyInterval } from './cleanup.js';
import { openAgentTab, type AgentTab, type AppBrowser } from './app-browser.js';
import { browserMcpServer, downloadsDirOf } from './browser-mcp.js';
import { defaultSpawnLogin, SignInWorker, type SpawnLogin } from './sign-in.js';
import { bringDependencyDirs, DependencyDirError } from './dependency-dirs.js';
import { withoutMcpEnv } from './mcp-servers.js';
import { SessionWorker } from './sessions.js';
import { applyPendingSecrets, checkEnv, withSavedSecrets, type SecretStore } from './secrets.js';
import { takeConnectorRequests } from './connector-requests.js';
import { localAgents, type LocalAgentsDeps } from './local-agents.js';
import { readInstructions, readRepoSkills, RepoSkillError, skillsForJob } from './job-skills.js';
import { askInChrome } from './browser-questions.js';
import { agentTerminal, browserTerminal, runTerminal, START_LIMIT_MS, uiCheckBrief, type TerminalEnd, type TerminalRequest, type TerminalSpec } from './terminal.js';
import { ATTACHABLE, modelFor, prCommentsKey } from '@runner-next/core';
import { deniedReadPaths, sessionEnv } from './agent-phase.js';
import { PreviewManager } from './preview.js';
import { LookWorker } from './lesson-look.js';

export interface RunnerDeps {
  cfg: RunnerConfig;
  client: ControlPlaneClient;
  adapters: Record<string, ProviderAdapter>;
  run: typeof runFn;
  newId: () => string;
  host: (profile: RepoProfile) => CodeHost | Promise<CodeHost>;
  env: Record<string, string | undefined>;
  /** This runner's saved secrets, for the added MCP servers that name them. */
  secrets: SecretStore;
  /** Where servers set up in Codex and Claude Code are read from (plan 58); the operator's own by default. */
  localAgents?: LocalAgentsDeps;
  /** The agent for a maker connected in Settings; Claude Code sent to that maker by default (plan 73). */
  makerAdapter?: (m: ConnectedMaker) => ProviderAdapter;
  skills: Map<string, Skill>;
  log?: (line: string) => void;
  /** How an agent's login runs for a sign-in from the UI; the agents' own CLIs by default. */
  spawnLogin?: SpawnLogin;
  /** What an attached terminal runs; the agent's own CLI by default. */
  terminal?: (r: TerminalRequest) => TerminalSpec;
  /** The desktop app's browser when it is running (plan 53); absent or null, and a check or a question uses Claude in Chrome. */
  appBrowser?: () => AppBrowser | null;
  /** The desktop app the board may open (board 42); none on a runner that cannot open it. */
  desktop?: DesktopHost;
  /** How often a job waiting at the PR approval has its pull request's state read; 5 minutes by default. */
  prCheckEveryMs?: number;
  /** How long an app's start waits for a port another job's app holds; the preview manager's 10 seconds by default. */
  portClashWaitMs?: number;
}

const RENEW_MS = 15_000;
const PR_CHECK_EVERY_MS = 5 * 60_000;
/** Read now waits at least this long after the last read, so a code host that keeps failing is not asked in a loop. */
const READ_NOW_RETRY_MS = 10_000;
const DIFF_CAP = 100 * 1024;
/** The control plane takes a failed phase's detail up to this length. */
const PHASE_DETAIL_MAX = 2000;
const DIFF_CAPS = { maxFileBytes: 200 * 1024, maxTotalBytes: 2 * 1024 * 1024 };
const exec = promisify(execFile);
const MAX_SHOT_BYTES = 2 * 1024 * 1024;
const BROWSER_QUESTION_WAIT_MS = 10 * 60_000;
const SHOT_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

type NetworkCheck = { ok: true } | { ok: false; reason: string };

/**
 * Asks an agent once per runner start whether its sandbox holds commands to the allowed domains. An agent with no such
 * check always does. One whose check fails or throws, or that this runner does not have, gets no domains, so its
 * network stays off.
 */
export function networkChecks(adapters: Record<string, ProviderAdapter>, log: (line: string) => void): (provider: string) => Promise<NetworkCheck> {
  const asked = new Map<string, Promise<NetworkCheck>>();
  const ask = async (provider: string): Promise<NetworkCheck> => {
    const adapter = adapters[provider];
    if (!adapter) return { ok: false, reason: `${provider} is not installed on this runner` };
    if (!adapter.networkCheck) return { ok: true };
    const answer = await adapter.networkCheck().catch((e): NetworkCheck => ({ ok: false, reason: e instanceof Error ? e.message : String(e) }));
    if (!answer.ok) log(`${provider} jobs run with the network off: ${answer.reason}`);
    return answer;
  };
  return provider => {
    if (!asked.has(provider)) asked.set(provider, ask(provider));
    return asked.get(provider)!;
  };
}

interface DriveState {
  /** Each agent's answer to whether it holds commands to the allowed domains on this machine. */
  network: (provider: string) => Promise<NetworkCheck>;
  makers: Makers;
  sessions: Map<JobId, LiveSession>;
  phaseRunning: Set<JobId>;
  previews: PreviewManager;
  /** Jobs whose check in the operator's Chrome is due, in order; only the first has its apps and its session running. */
  chromeChecks: Array<{ jobId: JobId; ticketKey: string }>;
}

/** Every agent the job's phases run on must exist on this runner; there is no silent fallback (S7). */
const requiredProviders = (job: JobState): string[] => providersFor(job);

function adapterFor(deps: RunnerDeps, job: JobState, phaseId: string): ProviderAdapter | null {
  return deps.adapters[agentFor(job, getPhase(templateFor(job), phaseId)).provider] ?? null;
}

/** A hand-off of up to about 8k tokens of the earlier conversation; the phase prompt carries the rest. */
const HANDOFF_BUDGET_CHARS = 32_000;

async function resetWorktree(worktree: string, baseCommit: string): Promise<void> {
  await exec('git', ['reset', '--quiet', '--hard', baseCommit], { cwd: worktree });
  await exec('git', ['clean', '-fdq'], { cwd: worktree });
}

async function buildContext(deps: RunnerDeps, job: JobState, generation: number, phaseId: string, repoName: string, worktree: string, jobDir: string, profile: RepoProfile,
  reportDownloads: (outcome: DownloadOutcome) => Promise<unknown>, handoff: string | null = null): Promise<PhaseContext> {
  const phase = getPhase(templateFor(job), phaseId);
  const [ticket, plan, verification, review, uiCheck] = await Promise.all(
    ['ticket', 'plan', 'verification', 'review', 'ui_check'].map(k => deps.client.latestArtifact(job.id, k)));
  const reentry = phaseId === 'implementation' && (job.attempts[phaseId] ?? 0) > 1 || (phaseId === 'implementation' && (verification || review));
  let feedbackKind: PhaseContext['feedbackKind'] = null;
  if (reentry && (verification || review)) {
    const newer = !review || (verification && verification.seq > review.seq) ? 'verification' : 'review';
    const content = newer === 'verification' ? verification!.content : review!.content;
    const failed = newer === 'verification' ? JSON.parse(content).status === 'fail' : JSON.parse(content).verdict === 'request_changes';
    if (failed) feedbackKind = newer;
  }
  const forReview = phaseId === 'review' && job.baseCommit;
  // An agent taking over implementation from another agent sees the changes the earlier one made.
  const showDiff = forReview || (handoff !== null && phaseId === 'implementation' && job.baseCommit);
  const attachments = await ensureAttachments(deps.client, job.id, jobDir, deps.log ?? (() => {}), reportDownloads);
  const followUp = phaseId === 'implementation' && job.followUpOpen;
  const sentFiles = phaseId !== 'implementation' ? undefined : job.fixRequest ? job.fixRequest.attachments : followUp ? job.followUps.at(-1)?.attachments : undefined;
  return {
    attachments,
    ...(phaseId === 'ui_check' ? { designImages: designImages(jobDir, attachments) } : {}),
    requestFiles: await fetchMessageFiles(deps.client, job.id, jobDir, sentFiles, deps.log ?? (() => {})),
    implementationReport: followUp || phaseId === 'review' ? (await deps.client.latestArtifact(job.id, 'implementation_report'))?.content ?? null : null,
    job, phase, attemptNo: job.attempts[phaseId] ?? 1, repoName,
    ticket: ticket?.content ?? null, plan: plan?.content ?? null,
    verification: verification?.content ?? null, review: review?.content ?? null, feedbackKind,
    diff: showDiff ? await diffText(worktree, job.baseCommit!, DIFF_CAP) : null,
    changedFiles: showDiff ? await changedFiles(worktree, job.baseCommit!) : [],
    handoff,
    reviewGuidelines: forReview ? await fileAt(worktree, job.baseCommit!, profile.reviewGuidelines) : null,
    projectInstructions: job.baseCommit ? await readInstructions(worktree, job.baseCommit, profile) : [],
    // The review judges only a check of the commit under review; implementation gets the latest, whichever commit.
    ...(phaseId === 'ui_check' || phaseId === 'review' ? { words: await deps.client.operatorWords(job.id, generation) } : {}),
    uiCheckRound: phaseId === 'ui_check' ? await uiCheckRound(worktree, job, profile, uiCheck?.content ?? null) : null,
    uiCheckResult: !uiCheck ? null
      : forReview ? (JSON.parse(uiCheck.content).commit === job.headCommit ? uiCheck.content : null)
      : phaseId === 'implementation' ? uiCheck.content : null,
  };
}

/** A browser check after a change: the request, and unless the repo checks everything every round, the last check and what changed since. */
export async function uiCheckRound(worktree: string, job: JobState, profile: RepoProfile, previous: string | null): Promise<PhaseContext['uiCheckRound']> {
  const commit = previous && profile.browserCheck.everyRound === 'changed' ? (JSON.parse(previous) as { commit?: string }).commit : undefined;
  // A rewind that reset the worktree can drop the commit the last check saw; then every criterion is checked.
  const changed = commit ? await changedFiles(worktree, commit).catch(() => null) : null;
  if (!job.checkRequest && !changed) return null;
  return { request: job.checkRequest, previous: changed ? previous : null, changedFiles: changed ?? [] };
}

/**
 * Claude in Chrome needs the operator's claude.ai sign-in and refuses a long-lived token or an API key, so the UI
 * check session drops both and uses the login stored on this machine. Its test login is added by name.
 */
export function uiCheckEnv(base: Record<string, string>, login: Record<string, string>): Record<string, string> {
  const env = { ...base, ...login };
  for (const k of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) delete env[k];
  return env;
}

export async function driveJob(deps: RunnerDeps, claim: Claim, signal?: AbortSignal, shared?: DriveState): Promise<void> {
  const { client, cfg } = deps;
  const log = deps.log ?? (() => {});
  const jobId = claim.job.id;
  const generation = claim.generation;
  const profile = claim.repo.profile;
  // A control plane that sends no list means the repo's own; a missing list must never open the sandbox's network.
  /** Fetches signed in as the push is, with the runner's token for the repo's code host. */
  const fetchWith = (profile: RepoProfile) => async (ref: string) => (await deps.host(profile)).fetch({ repoPath: profile.path, ref });
  const domainsFor = async (provider: string, inbox: Inbox): Promise<string[]> => {
    const domains = inbox.allowedDomains ?? profile.network.allowedDomains;
    return domains.length === 0 || (await state.network(provider)).ok ? domains : [];
  };
  const jobDir = join(cfg.dataDir, 'jobs', jobId);
  const worktree = join(jobDir, 'worktree');
  const state: DriveState = shared ?? { makers: new Map(), sessions: new Map(), phaseRunning: new Set(), previews: new PreviewManager(log, deps.portClashWaitMs), chromeChecks: [], network: networkChecks(deps.adapters, log) };
  // The MCP servers page is read before each phase, as the skill library is.
  const phaseDeps = async (adapter: ProviderAdapter, skills: Map<string, Skill>): Promise<AgentPhaseDeps> => ({
    client, adapter, pollMs: Math.max(10, cfg.pollSeconds * 1000), sessions: state.sessions, dataDir: cfg.dataDir, allowApiKey: cfg.allowApiKey, skills, signal, stallMs: cfg.stallMinutes * 60_000,
    mcp: { servers: await client.mcpServers(), env: deps.env, secrets: deps.secrets, runner: cfg.name }, log,
  });

  /** Every skill name a job may ask for: this runner's, the library's and the repo's named ones. */
  const knownSkills = async (job: JobState): Promise<Map<string, Skill>> => {
    const library = await client.librarySkills();
    const repo = profile.repoSkills.map(r => [r.name, { name: r.name } as Skill] as const);
    return new Map([...deps.skills, ...library.map(s => [s.name, s] as const), ...repo]);
  };

  const previewReport = (events: Array<Record<string, unknown> & { type: string }>) =>
    report(null, events).catch(e => log(`job ${jobId}: preview report: ${e instanceof Error ? e.message : String(e)}`));
  /** Each app is reconciled by itself: started when the job lists it as starting, stopped when the job no longer lists it. */
  /** Apps started for a look, which the job page does not list. */
  const lookedAt = new Set<string>();
  const reconcilePreviews = async (job: JobState, inbox: Inbox): Promise<void> => {
    const environment = inbox.preview ?? resolveEnvironment(profile, job.config.environment);
    for (const app of state.previews.apps(jobId)) {
      const listed = job.previews[app];
      if ((!listed || listed.status === 'failed') && !lookedAt.has(app)) await state.previews.stop(jobId, app);
    }
    for (const [app, listed] of Object.entries(job.previews)) {
      if (listed.status !== 'starting') continue;
      const setting = environment?.apps.find(a => a.name === app);
      if (!setting) {
        // The job switched to an environment without this app, or the profile dropped it.
        await state.previews.stop(jobId, app);
        await previewReport([{ type: 'preview.failed', app, reason: 'app_unknown', detail: `${environment ? `environment ${environment.name}` : 'the repo profile'} has no app ${app}` }]);
        continue;
      }
      const runningNow = state.previews.current(jobId, app);
      // The job switched environment: the app still running the old one is stopped here and started again below.
      if (runningNow) {
        const same = runningNow.command === setting.command && runningNow.port === setting.port && runningNow.path === setting.path;
        if (!same) await state.previews.stop(jobId, app);
        else if (runningNow.ready) await previewReport([{ type: 'preview.ready', app, url: `http://localhost:${runningNow.port}${runningNow.path}` }]);
      }
      if (!state.previews.running(jobId, app) && existsSync(join(worktree, '.git'))) {
        void state.previews.start(jobId, worktree, setting, deps.env, {
          ready: url => { void previewReport([{ type: 'preview.ready', app, url }]); },
          failed: (reason, detail, holder) => { void previewReport([{ type: 'preview.failed', app, reason, detail, ...(holder ? { holder } : {}) }]); },
          exited: detail => { void previewReport([{ type: 'preview.stopped', app, reason: 'exited', detail }]); },
        });
      }
    }
  };

  /**
   * While the chat agent replies, apps asked for meanwhile start and stop as between turns (plan 69): otherwise one asked
   * for mid-reply waits for the reply, and the agent finds nothing at its address.
   */
  const previewsDuring = async <T>(turn: Promise<T>): Promise<T> => {
    let over = false;
    const watch = (async () => {
      while (!over) {
        await sleep(cfg.pollSeconds * 1000, signal);
        if (over || signal?.aborted) return;
        try {
          const inbox = await client.inbox(jobId, generation);
          if (!over) await reconcilePreviews(inbox.job, inbox);
        } catch (e) {
          if (!(e instanceof StaleLeaseError)) log(`job ${jobId}: previews during the reply: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    })();
    try {
      return await turn;
    } finally {
      over = true;
      await watch;
    }
  };

  let lock: { release(): Promise<void> };
  try {
    lock = await acquireLock(jobDir);
  } catch (e) {
    if (e instanceof LockHeldError) {
      log(`job ${jobId}: ${e.message}; leaving it to the lease`);
      return;
    }
    throw e;
  }

  let lost = false;
  let seenSinceClaim = false;
  let ended = false;
  let prCheckedAt = 0;
  const renew = setInterval(() => {
    client.renew(jobId, generation).then(ok => {
      if (!ok) {
        lost = true;
        void state.sessions.get(jobId)?.session.interrupt();
      }
    }, () => {});
  }, Math.min(RENEW_MS, claim.leaseTtlSeconds * 1000 / 3));

  const closeSession = async () => {
    const live = state.sessions.get(jobId);
    state.sessions.delete(jobId);
    if (live) await live.session.close().catch(() => {});
  };
  const report = (phaseRunId: PhaseRunId | null, events: Array<Record<string, unknown> & { type: string }>) => client.report(jobId, generation, phaseRunId, events);
  /** Takes the job's places out of the one list every waiting look reads. */
  const leaveChromeLine = () => {
    for (let i = state.chromeChecks.length - 1; i >= 0; i--) if (state.chromeChecks[i]!.jobId === jobId) state.chromeChecks.splice(i, 1);
  };
  const setupMarker = join(jobDir, 'setup.done');
  /** Claude in Chrome saves a screenshot under the session's temp folder; this is that folder, the only place a named file is read from. */
  const shotsDir = join(jobDir, 'ui-check', 'shots');

  try {
    for (;;) {
      if (signal?.aborted) {
        await closeSession();
        await client.release(jobId, generation, 'released').catch(() => {});
        return;
      }
      if (lost) throw new StaleLeaseError('lease renewal failed');
      let inbox: Inbox;
      try {
        inbox = await client.inbox(jobId, generation);
      } catch (e) {
        if (e instanceof StaleLeaseError) throw e;
        log(`job ${jobId}: inbox failed: ${e instanceof Error ? e.message : String(e)}`);
        await sleep(cfg.pollSeconds * 1000, signal);
        continue;
      }
      const job = inbox.job;

      // The job's app for the operator: started on request, stopped when the request goes or a phase needs the worktree.
      // After a runner restart, a preview or UI check the job still lists is not running here: say so, never restart it unasked.
      if (!seenSinceClaim) {
        seenSinceClaim = true;
        const stale: Array<Record<string, unknown> & { type: string }> = [];
        for (const [app, p] of Object.entries(job.previews)) {
          if (p.status !== 'failed' && !state.previews.running(jobId, app)) stale.push({ type: 'preview.stopped', app, reason: 'exited', detail: 'the runner restarted; start the preview again' });
        }
        if (job.terminal?.purpose === 'ui_check' || job.terminal?.purpose === 'browser_question') stale.push({ type: 'terminal.detached', reason: 'exited' });
        if (stale.length > 0) {
          await report(null, stale).catch(e => log(`job ${jobId}: ${e instanceof Error ? e.message : String(e)}`));
          continue;
        }
      }

      await reconcilePreviews(job, inbox);

      if ((job.status === 'done' || job.status === 'cancelled') && inbox.messages.length > 0) {
        // A question after the job ended is answered from its record; the working copy is going or gone, and nothing moves.
        await state.previews.stop(jobId);
        await closeSession();
        const agent = agentFor(job, getPhase(templateFor(job), 'implementation'));
        const adapter = deps.adapters[agent.provider] ?? null;
        const blocked = makerProblem(state.makers, agent.provider, job.repoId);
        if (blocked) await answerWithoutAgent(client, { job, generation, messages: inbox.messages, text: blocked });
        else if (adapter) await answerFromRecord(await phaseDeps(adapter, new Map()), { job, generation, profile, allowedDomains: await domainsFor(agent.provider, inbox), model: agent.model, messages: inbox.messages });
        else await answerWithoutAgent(client, { job, generation, messages: inbox.messages, text: `This runner has no ${agent.provider} agent to answer questions about this job.` });
        continue;
      }

      if (job.status === 'done' || job.status === 'cancelled') {
        await state.previews.stop(jobId);
        await closeSession();
        await client.release(jobId, generation, 'released').catch(() => {});
        ended = true;
        return;
      }

      if (job.status === 'preflight') {
        const blocked = requiredProviders(job).flatMap(n => { const why = makerProblem(state.makers, n, job.repoId); return why ? [{ n, why }] : []; })[0];
        if (blocked) {
          await report(null, [{ type: 'preflight.failed', check: `provider:${blocked.n}`, output: blocked.why }]);
          continue;
        }
        const missing = requiredProviders(job).find(n => !deps.adapters[n]);
        if (missing) {
          await report(null, [{ type: 'preflight.failed', check: `provider:${missing}`, output: `${missing} is not installed on this runner` }]);
          continue;
        }
        if (templateFor(job).phases.some(p => p.id === 'ui_check') && !(inbox.preview ?? resolveEnvironment(profile, job.config.environment))?.apps.length) {
          await report(null, [{ type: 'preflight.failed', check: 'ui_check_preview', output: 'the pipeline checks the app in a browser, but the job\'s environment has no app to run' }]);
          continue;
        }
        const providers = requiredProviders(job).map(n => deps.adapters[n]!);
        const pf = await runPreflight({
          run: deps.run, env: deps.env, platform: process.platform, providers, dataDir: deps.cfg.dataDir,
          skills: {
            all: await knownSkills(job), requested: job.config.skills,
            ...(inbox.skillTemplate !== undefined ? { template: { asked: job.config.skillTemplate ?? profile.skillTemplate, resolved: inbox.skillTemplate } } : {}),
          },
          codeHost: async () => deps.host(profile),
        }, profile, cfg);
        if (!pf.ok) {
          await report(null, [{ type: 'preflight.failed', check: pf.check, output: pf.output }]);
          continue;
        }
        try {
          const requested = job.baseBranch ?? profile.defaultBase;
          const base = await resolveBase(profile.path, requested, fetchWith(profile));
          const branch = branchName(job.ticketKey, job.id);
          await createWorktree({ repoPath: profile.path, jobDir, baseCommit: base.baseCommit, branch });
          await bringDependencyDirs({ repoPath: profile.path, worktree, dirs: profile.dependencyDirs, log });
          await readRepoSkills(worktree, base.baseCommit, profile);
          writeFileSync(join(jobDir, 'base.json'), JSON.stringify({ ...base, requested, at: new Date().toISOString() }, null, 2));
          await report(null, [{ type: 'preflight.passed', baseCommit: base.baseCommit, branch }]);
        } catch (e) {
          const check = e instanceof DependencyDirError ? 'dependency_dirs' : e instanceof RepoSkillError ? 'repo_skills' : 'worktree';
          await report(null, [{ type: 'preflight.failed', check, output: e instanceof Error ? e.message : String(e) }]);
        }
        continue;
      }

      if (job.status === 'running') {
        // A phase marked running that this process is not executing belongs to an earlier attempt; give the job back.
        await closeSession();
        await client.release(jobId, generation, 'released').catch(() => {});
        return;
      }

      if (job.status === 'queued' && job.prCheckPending) {
        // A follow-up round adds to the pushed pull request; only this runner holds the code host's token to ask about it.
        let pr: 'open' | 'merged' | 'closed';
        try {
          pr = await (await deps.host(profile)).pullRequestState(job.prUrl!);
        } catch (e) {
          await report(null, [{ type: 'preflight.failed', check: 'pull_request', output: `could not read ${job.prUrl}: ${e instanceof Error ? e.message : String(e)}` }]);
          continue;
        }
        if (pr !== 'open') log(`job ${jobId}: ${job.prUrl} is ${pr}; the follow-up round ends`);
        await report(null, [{ type: 'pull_request.checked', state: pr }]);
        continue;
      }

      if (job.status === 'queued' && job.phase) {
        const phase = getPhase(templateFor(job), job.phase);
        if (!existsSync(join(worktree, '.git'))) {
          try {
            // A runner without the job's working copy (another machine, a wiped data folder) makes it again; a pushed job's comes from its branch.
            if (job.prUrl) await ensureBranch(profile.path, job.branch!, fetchWith(profile));
            await createWorktree({ repoPath: profile.path, jobDir, baseCommit: job.baseCommit!, branch: job.branch! });
            await bringDependencyDirs({ repoPath: profile.path, worktree, dirs: profile.dependencyDirs, log });
          } catch (e) {
            await report(null, [{ type: 'preflight.failed', check: e instanceof DependencyDirError ? 'dependency_dirs' : 'worktree', output: e instanceof Error ? e.message : String(e) }]);
            continue;
          }
        }
        if (job.worktreeResetPending) {
          await closeSession();
          await resetWorktree(worktree, job.baseCommit!);
        }
        if (phase.kind === 'agent') {
          const name = agentFor(job, phase).provider;
          const why = makerProblem(state.makers, name, job.repoId) ?? (deps.adapters[name] ? null : `${name} is not installed on this runner`);
          if (why) {
            await report(null, [{ type: 'preflight.failed', check: `provider:${name}`, output: why }]);
            continue;
          }
        }
        if ((phase.id === 'review' || phase.id === 'push') && job.headCommit) {
          const drift = await verifiedCommitDrift(worktree, job.headCommit);
          if (drift) {
            log(`job ${jobId}: ${phase.id} needs verification again: ${drift.detail}`);
            await report(null, [{ type: 'verification.invalidated', ...drift }]);
            continue;
          }
        }
        await state.previews.stop(jobId);
        // A failed check that sent the job straight to Fix is over; its place would hold up the phase's own looks and every other job.
        leaveChromeLine();
        const phaseRunId = deps.newId() as PhaseRunId;
        const started = await client.startPhase(jobId, generation, phase.id, phaseRunId).catch(e => {
          if (e instanceof StaleLeaseError) throw e;
          log(`job ${jobId}: start ${phase.id} rejected: ${e instanceof Error ? e.message : String(e)}`);
          return null;
        });
        if (!started?.started) continue;
        state.phaseRunning.add(jobId);
        try {
          await runPhase(started.job, phase.id, phaseRunId, inbox);
        } finally {
          state.phaseRunning.delete(jobId);
        }
        continue;
      }

      const sinceCheck = Date.now() - prCheckedAt;
      const readNow = job.prCommentsReadPending && sinceCheck >= READ_NOW_RETRY_MS;
      if (job.status === 'waiting' && job.gate === 'pr_gate' && job.prUrl && (readNow || sinceCheck >= (deps.prCheckEveryMs ?? PR_CHECK_EVERY_MS))) {
        // Only this runner holds the code host's token; the operator sees the state and marks the job complete.
        prCheckedAt = Date.now();
        try {
          const host = await deps.host(profile);
          const pr = await host.pullRequestState(job.prUrl);
          if ((pr === 'closed' ? 'abandoned' : pr) !== job.prState) {
            await report(null, [{ type: 'pull_request.checked', state: pr }]);
            continue;
          }
          if (pr === 'open' && !job.prUrl.startsWith('local://')) {
            const comments = await host.pullRequestComments(job.prUrl);
            if (job.prCommentsReadPending || prCommentsKey(comments) !== prCommentsKey(job.prComments)) {
              await report(null, [{ type: 'pull_request.comments_read', comments }]);
              continue;
            }
          }
        } catch (e) {
          if (e instanceof StaleLeaseError) throw e;
          log(`job ${jobId}: could not read ${job.prUrl}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }

      if (job.uiCheckSubmitted && ATTACHABLE.includes(job.status) && !job.terminal) {
        const sent = await sendCheckScreenshots().then(() => true, e => {
          if (e instanceof StaleLeaseError) throw e;
          log(`job ${jobId}: the check's screenshots were not sent: ${e instanceof Error ? e.message : String(e)}`);
          return false;
        });
        if (!sent) await sleep(cfg.pollSeconds * 1000, signal);
        continue;
      }

      const checkDue = awaitsOperatorCheck(job) && job.uiCheckAutoStart === 'due';
      const queuedAt = state.chromeChecks.findIndex(q => q.jobId === jobId);
      if (checkDue && queuedAt < 0) state.chromeChecks.push({ jobId, ticketKey: job.ticketKey });
      else if (queuedAt >= 0 && !checkDue && !(awaitsOperatorCheck(job) && job.terminal?.purpose === 'ui_check')) state.chromeChecks.splice(queuedAt, 1);

      if (checkDue && !job.terminal && state.chromeChecks[0]?.jobId === jobId) {
        // This job's turn: its apps start here, and the control plane attaches the check session once they are reported.
        const apps = await startTouchedApps(inbox, (app, detail) => { void previewReport([{ type: 'preview.stopped', app, reason: 'exited', detail }]); });
        const events = 'failed' in apps
          ? [{ type: 'ui_check.blocked', reason: apps.portInUse ? 'port_in_use' : 'app_did_not_load', detail: apps.failed.slice(0, PHASE_DETAIL_MAX) }]
          : apps.running.map(a => ({ type: 'preview.ready', app: a.name, url: a.url }));
        const taken = await report(null, events).then(() => true, e => {
          if (e instanceof StaleLeaseError) throw e;
          log(`job ${jobId}: the Chrome check did not start: ${e instanceof Error ? e.message : String(e)}`);
          return false;
        });
        if ('failed' in apps || !taken) await state.previews.stop(jobId);
        continue;
      }

      if (job.terminal?.purpose === 'ui_check' && ATTACHABLE.includes(job.status)) {
        const ended = await runUiCheckSession(job);
        const after = signal?.aborted ? null : await client.inbox(jobId, generation).then(i => i.job, () => null);
        // The job's own check ended with nothing recorded and nothing said: its apps and its place in the queue are given up.
        if (after && awaitsOperatorCheck(after) && !after.uiCheckBlocked && !after.uiCheckSubmitted) {
          const detail = ended === 'not_started' ? 'the check session did not start: its terminal printed nothing for 2 minutes'
            : ended === 'stalled' ? `the check session wrote nothing for ${cfg.stallMinutes} minutes`
            : ended === 'exited' ? 'the check session ended without a result' : 'the check session was detached before it gave a result';
          await report(null, [{ type: 'ui_check.blocked', reason: 'no_result', detail }]).catch(e => {
            if (e instanceof StaleLeaseError) throw e;
            log(`job ${jobId}: ${e instanceof Error ? e.message : String(e)}`);
          });
        }
        continue;
      }

      if (job.terminal && ATTACHABLE.includes(job.status)) {
        await closeSession();
        const template = templateFor(job);
        const current = job.phase ? getPhase(template, job.phase) : null;
        const writing = job.status === 'paused' && current?.kind === 'agent' && current.access === 'write';
        const agentPhase = current?.kind === 'agent' ? current : getPhase(template, template.phases.find(p => p.kind === 'agent')!.id);
        const tmp = join(jobDir, 'tmp');
        if (writing) mkdirSync(tmp, { recursive: true });
        // The agent that owns the builder session opens it; with no session yet, the phase's own agent starts one.
        const owner = (inbox.builderSessionId ? inbox.builderProvider as ProviderName | null : null) ?? agentFor(job, agentPhase).provider;
        const agent = agentFor(job, agentPhase);
        const blocked = makerProblem(state.makers, owner, job.repoId);
        if (blocked) {
          await answerWithoutAgent(client, { job, generation, messages: [], text: blocked });
          await report(null, [{ type: 'terminal.detached', reason: 'exited' }]);
          continue;
        }
        const env = { ...withoutMcpEnv(sessionEnv(cfg.allowApiKey), await client.mcpServers()), ...(owner === 'codex' ? { CODEX_HOME: codexHome(cfg) } : {}) };
        const model = agent.provider === owner ? agent.model : '';
        await runTerminal({ cfg, client, spec: deps.terminal ?? agentTerminal, log, signal }, {
          provider: owner, job, generation, worktree, profile, allowedDomains: await domainsFor(owner, inbox), access: writing ? 'write' : 'read',
          model,
          sessionId: inbox.builderSessionId, writablePaths: writing ? [worktree, tmp] : [],
          deniedReadPaths: deniedReadPaths(cfg.dataDir),
          env: await deps.adapters[owner]?.terminalEnv?.(env, model) ?? env,
        });
        continue;
      }

      if ((job.status === 'waiting' || job.status === 'needs_input') && inbox.messages.length > 0 && (inbox.builderSessionId || state.sessions.has(jobId))) {
        // The discussion continues in the builder session, on the agent that owns it.
        const owner = state.sessions.get(jobId)?.provider ?? inbox.builderProvider ?? agentFor(job, getPhase(templateFor(job), 'analysis')).provider;
        const blocked = makerProblem(state.makers, owner, job.repoId);
        if (blocked) {
          await closeSession();
          await answerWithoutAgent(client, { job, generation, messages: inbox.messages, text: blocked });
          continue;
        }
        const adapter = deps.adapters[owner] ?? null;
        if (adapter) {
          await previewsDuring(runDiscussionTurn(await phaseDeps(adapter, await skillsForJob({ runner: deps.skills, client, job, worktree, profile, template: inbox.skillTemplate })), { job, generation, phaseRunId: null, profile, allowedDomains: await domainsFor(owner, inbox), worktree, messages: inbox.messages, builderSessionId: inbox.builderSessionId,
            askBrowser: (url, question) => askBrowser(job, null, url, question, { apps: (inbox.preview ?? resolveEnvironment(profile, job.config.environment))?.apps ?? [] }), environment: inbox.preview ?? null }));
          continue;
        }
      }

      await sleep(cfg.pollSeconds * 1000, signal);
    }
  } catch (e) {
    const live = state.sessions.get(jobId);
    if (live) await live.session.interrupt().catch(() => {});
    await closeSession();
    if (!(e instanceof StaleLeaseError)) {
      log(`job ${jobId}: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      // A runner fault must show on the job, not leave it holding a lease that looks busy until it expires.
      await report(null, [{ type: 'preflight.failed', check: 'runner_error', output: e instanceof Error ? e.message : String(e) }]).catch(() => {});
      await client.release(jobId, generation, 'released').catch(() => {});
    }
  } finally {
    await state.previews.stop(jobId);
    leaveChromeLine();
    clearInterval(renew);
    await lock.release();
    // Claiming an ended job for a question made its folder again when clean-up had removed it; an empty one goes.
    if (ended && existsSync(jobDir)) try { rmdirSync(jobDir); } catch { /* the working copy is still there for clean-up */ }
  }

  /** Sends the files the submitted check names, those inside the session's folder that are images within the size limit, then empties the folder. */
  async function sendCheckScreenshots(): Promise<void> {
    const held = await client.latestArtifact(jobId, 'ui_check_held');
    const body = JSON.parse(held?.content ?? '{}') as { body?: { criteria?: Array<{ screenshots?: string[] }> } };
    const names = [...new Set((body.body?.criteria ?? []).flatMap(c => c.screenshots ?? []))];
    const root = existsSync(shotsDir) ? realpathSync(shotsDir) + sep : null;
    const files = names.flatMap(name => {
      try {
        const real = realpathSync(name);
        const mimeType = SHOT_TYPES[real.split('.').at(-1)!.toLowerCase()];
        const stat = statSync(real);
        if (!root || !real.startsWith(root) || !mimeType || !stat.isFile() || stat.size === 0 || stat.size > MAX_SHOT_BYTES) return [];
        return [{ name, mimeType, base64: readFileSync(real).toString('base64') }];
      } catch {
        return [];
      }
    });
    await client.uiCheckFiles(jobId, generation, files);
    rmSync(shotsDir, { recursive: true, force: true });
  }

  /** A tab of the desktop app's browser for one session of this job; null when the app is not running. */
  async function appTab(title: string, downloadsDir: string): Promise<AgentTab | null> {
    const app = deps.appBrowser?.() ?? null;
    const tab = app ? await openAgentTab(app, title, fetch, downloadsDir) : null;
    if (tab) log(`job ${jobId}: ${title} in the app browser`);
    return tab;
  }

  /** The agent for browser work and the environment its session gets; a test login already in `env` stays. */
  async function browserWork(job: JobState, app: boolean, env: Record<string, string>) {
    const agent = browserAgent(job, { app, adapters: deps.adapters, makers: state.makers });
    const own = agent.provider === 'codex' ? { ...env, CODEX_HOME: codexHome(cfg) } : await deps.adapters[agent.provider]?.terminalEnv?.(env, agent.model) ?? env;
    return { ...agent, env: own };
  }

  /** A fresh session that checks the preview in the app browser when it runs, or in the operator's Chrome, and reports through a job-scoped token. */
  async function runUiCheckSession(job: JobState): Promise<TerminalEnd> {
    // One empty folder for every UI check session, so Claude Code's trust prompt is answered once, not per job.
    const workspace = join(cfg.dataDir, 'ui-check-workspace');
    mkdirSync(workspace, { recursive: true });
    const dir = join(jobDir, 'ui-check');
    mkdirSync(dir, { recursive: true });
    rmSync(shotsDir, { recursive: true, force: true });
    mkdirSync(shotsDir, { recursive: true });
    const { token, tokenId } = await client.uiCheckToken(jobId, generation);
    const mcpConfigPath = join(dir, 'mcp.json');
    const secretsFile = join(dir, 'secrets.env');
    const tab = await appTab(`${job.ticketKey} · UI check`, downloadsDirOf(shotsDir));
    try {
      const plan = await client.latestArtifact(jobId, 'plan');
      let criteria: string[] = [];
      try { criteria = (JSON.parse(plan?.content ?? '{}') as { acceptanceCriteria?: string[] }).acceptanceCriteria ?? []; } catch { criteria = []; }
      const round = await uiCheckRound(worktree, job, profile, (await client.latestArtifact(jobId, 'ui_check'))?.content ?? null);
      const withSaved = await withSavedSecrets(deps.env, deps.secrets);
      const login = Object.fromEntries(['PREVIEW_LOGIN_EMAIL', 'PREVIEW_LOGIN_PASSWORD'].flatMap(k => withSaved[k] ? [[k, withSaved[k]!]] : []));
      const apps = Object.entries(job.previews).flatMap(([name, p]) => p.status === 'ready' && p.url ? [{ name, url: p.url }] : []);
      // In the app browser the proxy types the test login, so it goes into the proxy's file and not the session's environment.
      if (tab) writeFileSync(secretsFile, Object.entries(login).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
      const browser = tab ? browserMcpServer({ tool: 'chrome-devtools', origins: [...new Set(apps.map(a => new URL(a.url).origin))], outputDir: shotsDir, secretsFile, attach: tab }) : null;
      writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: {
        'runner-next': { type: 'http', url: `${cfg.controlPlaneUrl.replace(/\/$/, '')}/mcp`, headers: { Authorization: `Bearer ${token}` } },
        ...(browser ? { browser: { command: browser.command, args: browser.args } } : {}),
      } }), { mode: 0o600 });
      const agent = await browserWork(job, tab !== null, { ...uiCheckEnv(withoutMcpEnv(sessionEnv(cfg.allowApiKey), await client.mcpServers()), tab ? {} : login), TMPDIR: shotsDir });
      return await runTerminal({ cfg, client, spec: deps.terminal ?? browserTerminal, log, signal }, {
        ...agent, job, generation, worktree, profile, allowedDomains: [], access: 'read',
        sessionId: null, writablePaths: [], deniedReadPaths: deniedReadPaths(cfg.dataDir),
        purpose: 'ui_check', cwd: workspace,
        uiCheck: {
          mcpConfigPath, readDir: attachmentsDir(jobDir), browser: tab ? 'app' : 'chrome', shotsDir,
          brief: uiCheckBrief({ ticketKey: job.ticketKey, jobId, criteria, designImages: designImages(jobDir, savedAttachments(jobDir)), testLogin: Boolean((tab || process.platform !== 'win32') && login.PREVIEW_LOGIN_EMAIL && login.PREVIEW_LOGIN_PASSWORD), apps, browser: tab ? 'app' : 'chrome', round, words: await client.operatorWords(jobId, generation) }),
        },
        startMs: START_LIMIT_MS, ...(cfg.stallMinutes > 0 ? { idleMs: cfg.stallMinutes * 60_000 } : {}),
      });
    } finally {
      rmSync(mcpConfigPath, { force: true });
      rmSync(secretsFile, { force: true });
      await tab?.done();
      await client.revokeUiCheckToken(jobId, generation, tokenId).catch(e => log(`job ${jobId}: revoke UI check token: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  /** A phase's question to the operator's Chrome, or the chat's while the job waits: a fresh session in its turn on the Chrome line, as the browser checks (plan 52). */
  async function askBrowser(job: JobState, phaseRunId: PhaseRunId | null, url: string, question: string, during: { apps?: EnvironmentApp[]; cancel?: AbortSignal } = {}): Promise<string> {
    const withSaved = await withSavedSecrets(deps.env, deps.secrets);
    const login = Object.fromEntries(['PREVIEW_LOGIN_EMAIL', 'PREVIEW_LOGIN_PASSWORD'].flatMap(k => withSaved[k] ? [[k, withSaved[k]!]] : []));
    const workspace = join(cfg.dataDir, 'ui-check-workspace');
    mkdirSync(workspace, { recursive: true });
    return askInChrome({
      client, controlPlaneUrl: cfg.controlPlaneUrl, dir: join(jobDir, 'browser-question'), shotsDir: join(jobDir, 'browser-question', 'shots'),
      queue: state.chromeChecks, pollMs: Math.max(20, cfg.pollSeconds * 1000), waitMs: BROWSER_QUESTION_WAIT_MS,
      env: async () => uiCheckEnv(withoutMcpEnv(sessionEnv(cfg.allowApiKey), await client.mcpServers()), login),
      testLogin: Boolean(login.PREVIEW_LOGIN_EMAIL && login.PREVIEW_LOGIN_PASSWORD), log,
      ...(signal ? { signal } : {}), appTab, openApp: (at, cancel) => openLookedAtApp(during.apps ?? [], at, cancel),
      runSession: async r => runTerminal({ cfg, client, spec: deps.terminal ?? browserTerminal, log, signal: r.signal }, {
        ...await browserWork(job, r.browser === 'app', r.env), job, generation, worktree, profile, allowedDomains: [], access: 'read',
        sessionId: null, writablePaths: [], deniedReadPaths: deniedReadPaths(cfg.dataDir), purpose: 'browser_question', cwd: workspace,
        uiCheck: { mcpConfigPath: r.mcpConfigPath, brief: r.brief, browser: r.browser, shotsDir: r.shotsDir },
        startMs: START_LIMIT_MS, ...(cfg.stallMinutes > 0 ? { idleMs: cfg.stallMinutes * 60_000 } : {}),
      }),
    }, { job, generation, phaseRunId, url, question, ...(during.cancel ? { cancel: during.cancel } : {}) });
  }

  /** The job's app at a localhost address, started for one look and stopped after it, unless the job page lists it by then (plans 78 and 80). */
  async function openLookedAtApp(apps: EnvironmentApp[], at: string, cancel?: AbortSignal): Promise<{ stop(): Promise<void> } | { failed: string } | null> {
    const { hostname, port } = new URL(at);
    const app = ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? apps.find(a => String(a.port) === port) : undefined;
    if (!app || state.previews.current(jobId, app.name)?.ready) return null;
    if (state.previews.running(jobId, app.name)) {
      // The operator started it a moment ago; it ends by itself when it takes too long.
      while (state.previews.running(jobId, app.name) && !state.previews.current(jobId, app.name)?.ready && !cancel?.aborted && !signal?.aborted) await sleep(200, signal);
      return cancel?.aborted || state.previews.current(jobId, app.name)?.ready ? null : { failed: `the ${app.name} app did not start` };
    }
    const stop = async () => {
      const listed = await client.inbox(jobId, generation).then(i => i.job.previews[app.name], () => undefined);
      lookedAt.delete(app.name);
      if (!listed || listed.status === 'failed') await state.previews.stop(jobId, app.name);
    };
    const onCancel = () => { void stop(); };
    lookedAt.add(app.name);
    cancel?.addEventListener('abort', onCancel, { once: true });
    let ready = false;
    let failed = 'it was stopped';
    try {
      await state.previews.start(jobId, worktree, app, deps.env, { ready: () => { ready = true; }, failed: (_reason, detail) => { failed = detail; }, exited: () => {} });
    } finally {
      cancel?.removeEventListener('abort', onCancel);
    }
    if (ready) return { stop };
    lookedAt.delete(app.name);
    return { failed: `the ${app.name} app did not start: ${failed}` };
  }

  type StartedApps = { failed: string; portInUse?: boolean; holder?: PortHolder } | { apps: EnvironmentApp[]; running: Array<{ name: string; url: string; changedPaths: string[] }> };

  /** The apps the job's change touches, started one after the other; an app already up is taken as it is. */
  async function startTouchedApps(inbox: Inbox, exited: (app: string, detail: string) => void = () => {}): Promise<StartedApps> {
    const environment = inbox.preview ?? resolveEnvironment(profile, inbox.job.config.environment);
    if (!environment?.apps.length) return { failed: 'the job\'s environment has no app to run' };
    const apps = touchedApps(environment, await changedFiles(worktree, inbox.job.baseCommit!));
    const running: Array<{ name: string; url: string; changedPaths: string[] }> = [];
    for (const app of apps) {
      const started: { url?: string; failed?: string; reason?: string; holder?: PortHolder } = {};
      const up = state.previews.current(jobId, app.name);
      if (up?.ready) started.url = `http://localhost:${up.port}${up.path}`;
      else {
        await state.previews.start(jobId, worktree, app, deps.env, {
          ready: url => { started.url = url; },
          failed: (reason, detail, holder) => { Object.assign(started, { failed: detail, reason, holder }); },
          exited: detail => exited(app.name, detail),
        });
      }
      if (!started.url) {
        return { failed: `the ${app.name} app did not start: ${started.failed ?? 'no answer'}`, portInUse: started.reason === 'port_in_use', ...(started.holder ? { holder: started.holder } : {}) };
      }
      running.push({ name: app.name, url: started.url, changedPaths: app.changedPaths });
    }
    return { apps, running };
  }

  /**
   * For the UI check phase: the apps the job's change touches, started by the runner one after the other, a secrets
   * file with the test login for the browser only (never the agent's environment), and the headless browser limited
   * to the started apps' origins.
   */
  async function openUiCheckBrowser(phaseRunId: PhaseRunId, inbox: Inbox): Promise<{ failed: string; portInUse?: boolean; holder?: PortHolder } | { ctx: NonNullable<PhaseContext['uiCheck']>; session: { mcpServers: Array<{ name: string; command: string; args: string[] }>; screenshotDir: string } }> {
    const dir = join(jobDir, 'ui-check');
    const screenshotDir = join(dir, phaseRunId);
    mkdirSync(screenshotDir, { recursive: true });
    const secretsFile = join(dir, 'secrets.env');
    const withSaved = await withSavedSecrets(deps.env, deps.secrets);
    const login = ['PREVIEW_LOGIN_EMAIL', 'PREVIEW_LOGIN_PASSWORD'].flatMap(k => withSaved[k] ? [`${k}=${withSaved[k]}`] : []);
    writeFileSync(secretsFile, login.join('\n') + '\n', { mode: 0o600 });
    const started = await startTouchedApps(inbox);
    if ('failed' in started) return started;
    const { apps, running } = started;
    return {
      ctx: { apps: running, login: login.length === 2, tool: profile.browserCheck.tool },
      session: { mcpServers: [browserMcpServer({ tool: profile.browserCheck.tool, origins: apps.map(a => `http://localhost:${a.port}`), outputDir: screenshotDir, secretsFile })], screenshotDir },
    };
  }

  async function runPhase(job: JobState, phaseId: string, phaseRunId: PhaseRunId, inbox: Inbox): Promise<void> {
    const phase = getPhase(templateFor(job), phaseId);
    if (phase.kind === 'agent') {
      const environment = inbox.preview ?? resolveEnvironment(profile, job.config.environment);
      if (phaseId === 'ui_check' && environment?.browserCheck === 'operator') {
        // The headless browser cannot sign in to this environment: no agent runs, and the check is made in the operator's Chrome, one job at a time.
        const ahead = state.chromeChecks.find(q => q.jobId !== jobId);
        if (!state.chromeChecks.some(q => q.jobId === jobId)) state.chromeChecks.push({ jobId, ticketKey: job.ticketKey });
        await report(phaseRunId, [{ type: 'phase.failed', phaseId, reason: 'ui_check_by_operator', detail: ahead ? `waiting for the browser check of ${ahead.ticketKey} to finish` : 'starting the apps for the check in Chrome' }]);
        return;
      }
      const adapter = adapterFor(deps, job, phaseId);
      if (!adapter) {
        await report(phaseRunId, [{ type: 'phase.failed', phaseId, reason: 'provider_unavailable' }]);
        return;
      }
      const next = agentFor(job, phase);
      const live = state.sessions.get(jobId);
      // A session bound before plan 14 has no recorded agent; those jobs ran on one agent, so it is the configured one.
      const builder: PhaseAgent | null = live ? { provider: live.provider as PhaseAgent['provider'], model: live.model }
        : inbox.builderSessionId ? { provider: (inbox.builderProvider ?? next.provider) as PhaseAgent['provider'], model: next.model } : null;
      let builderSessionId = inbox.builderSessionId;
      let handoff: string | null = null;
      if (phaseId === 'implementation' && job.followUpOpen) {
        // A follow-up round starts a new session; its prompt carries the plan, the last report and the request.
        await closeSession();
        builderSessionId = null;
      } else if (sessionPlan(phase, builder, next) === 'fresh_with_handoff') {
        await closeSession();
        builderSessionId = null;
        const brief = buildHandoff({ from: builder!.provider, items: await client.transcript(jobId, generation), budgetChars: HANDOFF_BUDGET_CHARS });
        handoff = brief.text || null;
        log(`job ${jobId}: ${phaseId} moves from ${builder!.provider} to ${next.provider}; a fresh session gets a hand-off of ${brief.included.length} items`);
        if (handoff) {
          await report(phaseRunId, [{ type: 'phase.output_submitted', output: 'handoff', content: JSON.stringify({ from: builder!.provider, to: next.provider, included: brief.included, omitted: brief.omitted, text: handoff }) }]);
        }
      }
      const ctx = await buildContext(deps, job, generation, phaseId, claim.repo.name, worktree, jobDir, profile,
        outcome => report(phaseRunId, [{ type: 'attachments.downloaded', ...outcome }]), handoff);
      ctx.lessons = inbox.lessons ?? [];
      ctx.sites = environment?.sites.length ? { environment: environment.name, sites: environment.sites } : null;
      ctx.apps = phaseId === 'ui_check' ? [] : environment?.apps.map(x => ({ name: x.name, url: `http://localhost:${x.port}${x.path}` })) ?? [];
      const skills = await skillsForJob({ runner: deps.skills, client, job, worktree, profile, template: inbox.skillTemplate });
      let uiCheck: Parameters<typeof runAgentPhase>[1]['uiCheck'];
      if (phaseId === 'ui_check') {
        const browser = await openUiCheckBrowser(phaseRunId, inbox);
        if ('failed' in browser) {
          await state.previews.stop(jobId);
          rmSync(join(jobDir, 'ui-check', 'secrets.env'), { force: true });
          log(`job ${jobId}: UI check cannot start the preview: ${browser.failed}`);
          // A port in use stays in use: its own reason, which stops the job once instead of using up the attempts.
          await report(phaseRunId, [{
            type: 'phase.failed', phaseId, reason: browser.portInUse ? 'preview_port_in_use' : 'preview_failed', detail: browser.failed.slice(0, PHASE_DETAIL_MAX),
            ...(browser.holder ? { holder: browser.holder } : {}),
          }]);
          return;
        }
        ctx.uiCheck = browser.ctx;
        uiCheck = browser.session;
      }
      let outcome: Awaited<ReturnType<typeof runAgentPhase>>;
      try {
        outcome = await runAgentPhase(await phaseDeps(adapter, skills), {
          job, generation, phaseRunId, phase, profile, allowedDomains: await domainsFor(adapter.name, inbox), worktree, ctx, builderSessionId, ...(uiCheck ? { uiCheck } : {}),
          currentDomains: async () => domainsFor(adapter.name, await client.inbox(jobId, generation)),
          install: input => runInstall(deps.run, worktree, input),
          askBrowser: (url, question, cancel) => askBrowser(job, phaseRunId, url, question, { apps: environment?.apps ?? [], cancel }),
        });
      } finally {
        if (phaseId === 'ui_check') {
          await state.previews.stop(jobId);
          rmSync(join(jobDir, 'ui-check', 'secrets.env'), { force: true });
        }
      }
      if (outcome.kind === 'aborted' || signal?.aborted) return;
      if (outcome.kind === 'succeeded') await report(phaseRunId, [{ type: 'phase.succeeded', phaseId }]);
      else await report(phaseRunId, [{ type: 'phase.failed', phaseId, reason: outcome.reason, ...(outcome.reason === 'mcp_env_missing' || outcome.reason === 'usage_limit' ? { detail: outcome.detail.slice(0, PHASE_DETAIL_MAX) } : {}) }]);
      return;
    }
    if (phaseId === 'verification') {
      // The chat follows the checks as they run (plan 54); a line that cannot be posted never fails the verification.
      const say = (items: Parameters<typeof client.activity>[3]) => client.activity(jobId, generation, phaseRunId, items)
        .catch(e => log(`job ${jobId}: verification line not posted: ${e instanceof Error ? e.message : String(e)}`));
      const { result, setupRan, setupHash } = await runVerification({ run: deps.run, onStep: step => say([checkItem(step)]) }, {
        worktree, jobDir, baseCommit: job.baseCommit!, profile, ticketKey: job.ticketKey,
        lastSetup: existsSync(setupMarker) ? readFileSync(setupMarker, 'utf8').trim() : null,
        env: await checkEnv(deps.secrets),
      });
      if (setupRan && result.checks.every(c => c.name !== 'setup' || c.exitCode === 0)) {
        mkdirSync(jobDir, { recursive: true });
        writeFileSync(setupMarker, setupHash);
      }
      await say([{ kind: 'text', payload: { text: verificationSummary(result) } }]);
      const fp = fingerprint(result);
      // What the operator reviews before approving the push: the verified commit, file by file.
      const changes = result.headCommit !== job.baseCommit
        ? [{ type: 'phase.output_submitted', output: 'diff', content: JSON.stringify(await fileDiffs(worktree, job.baseCommit!, result.headCommit, DIFF_CAPS)) }]
        : [];
      await report(phaseRunId, [
        ...changes,
        { type: 'phase.output_submitted', output: 'verification', content: JSON.stringify(result) },
        result.status === 'pass'
          ? { type: 'phase.succeeded', phaseId, headCommit: result.headCommit }
          : result.failure === 'check_not_started'
            ? { type: 'phase.failed', phaseId, reason: 'check_not_started', detail: notStartedDetail(result).slice(0, PHASE_DETAIL_MAX) }
            : { type: 'phase.failed', phaseId, reason: 'verification_failed', ...(fp ? { fingerprint: fp } : {}) },
      ]);
      return;
    }
    if (phaseId === 'push') {
      const [ticket, plan, verification, review, uiCheck] = await Promise.all(['ticket_context', 'plan', 'verification', 'review', 'ui_check'].map(k => client.latestArtifact(job.id, k)));
      const title = pullRequestTitle(ticketKeys(job), ticket?.content ?? null, profile.pullRequest.titleFormat, plan?.content ?? null);
      const body = pullRequestBody({
        ticketKey: job.ticketKey, ticket: ticket?.content ?? null, jobId: job.id, plan: plan?.content ?? null, verification: verification?.content ?? null,
        review: review?.content ?? null, uiCheck: uiCheck?.content ?? null, headCommit: job.headCommit, followUps: job.followUps,
      });
      let host: CodeHost;
      try {
        host = await deps.host(profile);
      } catch (e) {
        await report(phaseRunId, [{ type: 'phase.failed', phaseId, reason: 'push_failed' }]);
        log(`job ${jobId}: code host: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      const outcome = await runPush({ host }, { worktree, job, profile, title, body });
      const replied = outcome.ok ? await replyToPrComments(host, job) : null;
      for (const r of replied?.replies ?? []) if (!r.ok) log(`job ${jobId}: reply to review comment ${r.id} failed: ${r.detail}`);
      await report(phaseRunId, [...(replied ? [{ type: 'pull_request.replied' as const, ...replied }] : []), outcome.ok
        ? { type: 'phase.succeeded', phaseId, prUrl: outcome.prUrl }
        : { type: 'phase.failed', phaseId, reason: outcome.reason, ...(outcome.reason === 'branch_moved' ? { detail: outcome.detail } : {}) }]);
      if (!outcome.ok) log(`job ${jobId}: push failed: ${outcome.reason}: ${outcome.detail}`);
      return;
    }
    await report(phaseRunId, [{ type: 'phase.failed', phaseId, reason: 'unknown_runner_phase' }]);
  }
}

const MODEL_LIST_TIMEOUT_MS = 30_000;
const ACCOUNT_TIMEOUT_MS = 15_000;

interface AgentStatus { signedIn: boolean; detail: string; network?: { ok: boolean; detail: string }; account?: AgentAccount }

/** Whether each agent is signed in on this runner and, for one that is asked, whether it holds to the allowed domains; for Settings. */
async function agentStatus(adapters: Record<string, ProviderAdapter>, network: DriveState['network']): Promise<Record<string, AgentStatus>> {
  const out: Record<string, AgentStatus> = {};
  await Promise.all(Object.entries(adapters).map(async ([name, adapter]) => {
    const a = await adapter.available().catch(e => ({ ok: false as const, reason: e instanceof Error ? e.message : String(e) }));
    out[name] = a.ok ? { signedIn: true, detail: 'Signed in' } : { signedIn: false, detail: a.reason.slice(0, 2000) };
    const account = a.ok ? await accountOf(adapter) : null;
    if (account) out[name].account = account;
    if (adapter.networkCheck) {
      const n = await network(name);
      out[name].network = { ok: n.ok, detail: n.ok ? '' : n.reason.slice(0, 2000) };
    }
  }));
  return out;
}

/** As whom an agent is signed in; null when it does not say, fails or takes too long, as an older one may. */
async function accountOf(adapter: ProviderAdapter): Promise<AgentAccount | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      adapter.account?.() ?? null,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ACCOUNT_TIMEOUT_MS); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Each agent's model list; an agent that cannot say is left out, and the UI falls back to its built-in list. */
async function listModels(adapters: Record<string, ProviderAdapter>, log: (line: string) => void): Promise<Record<string, ModelInfo[]>> {
  const out: Record<string, ModelInfo[]> = {};
  // A maker's models are the ones listed in Settings.
  await Promise.all(Object.entries(adapters).filter(([name]) => !isMaker(name)).map(async ([name, adapter]) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      out[name] = await Promise.race([
        adapter.models(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), MODEL_LIST_TIMEOUT_MS); }),
      ]);
    } catch (e) {
      log(`${name} did not list its models: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(timer);
    }
  }));
  return out;
}

export async function runLoop(deps: RunnerDeps, signal: AbortSignal): Promise<void> {
  await initWindows();
  const { client, cfg } = deps;
  const log = deps.log ?? (() => {});
  const state: DriveState = { makers: new Map(), sessions: new Map(), phaseRunning: new Set(), previews: new PreviewManager(log, deps.portClashWaitMs), chromeChecks: [], network: networkChecks(deps.adapters, log) };
  const drives = new Map<JobId, Promise<void>>();

  const claudeDir = deps.env.CLAUDE_CONFIG_DIR ?? join(deps.env.HOME ?? homedir(), '.claude');
  // The hello carries this runner's skills and models to the UI; it is repeated until the control plane takes it.
  let greeted = false;
  let models: Record<string, ModelInfo[]> | null = null;
  let envNames: string[] = [];
  const repoWebs: Record<string, { provider: 'github' | 'azure-devops'; web: string }> = {};
  // The board shows whether the desktop app is open; the hello says so again when that changes.
  let desktopNow: DesktopState | null = null;
  const desktop = async () => {
    if (!deps.desktop) return;
    defaultAtSignIn(deps.desktop);
    await takeDesktopRequests({ client, host: deps.desktop, log });
    const now = desktopState(deps.desktop);
    if (JSON.stringify(now) !== JSON.stringify(desktopNow)) { desktopNow = now; greeted = false; }
  };
  const hello = async () => {
    if (greeted) return;
    models ??= await listModels(deps.adapters, log);
    const agents = await agentStatus(deps.adapters, state.network);
    const codex = await deps.adapters.codex?.version?.();
    greeted = await client.hello({ name: cfg.name, repoIds: cfg.repoIds, capabilities: [], toolchain: codex ? { codex } : {}, skills: [...deps.skills.values()], dataDir: cfg.dataDir, models, agents, envNames, repoWeb: repoWebs, claudeSetup: readClaudeSetup(claudeDir), desktop: desktopNow })
      .then(() => true, e => { log(`hello failed: ${e instanceof Error ? e.message : String(e)}`); return false; });
  };
  const cleanup = everyInterval(async () => {
    await cleanupWorktrees({ client, dataDir: cfg.dataDir, log, busy: id => drives.has(id as JobId) })
      .then(n => { if (n) log(`clean-up: removed the worktrees of ${n} finished job${n === 1 ? '' : 's'}`); })
      .catch(e => log(`clean-up failed: ${e instanceof Error ? e.message : String(e)}`));
  }, CLEANUP_EVERY_MS);
  // A sign-in from Settings; once an agent signs in, the next hello reports it and its models.
  const signIns = new SignInWorker({
    client, spawn: deps.spawnLogin ?? (provider => defaultSpawnLogin(codexHome(cfg))(provider)), log,
    onSignedIn: () => { greeted = false; models = null; },
    account: async provider => {
      const adapter = deps.adapters[provider];
      const a = adapter && await accountOf(adapter);
      return a?.email ? [a.email, a.plan].filter(Boolean).join(', ') : null;
    },
    // Claude takes the token over a sign-in, so the agent would go on as the token's account.
    signedInNote: provider => provider === 'claude' && deps.env.CLAUDE_CODE_OAUTH_TOKEN
      ? 'This runner still has CLAUDE_CODE_OAUTH_TOKEN in its environment, which Claude uses instead: remove it from runner.env and restart for jobs to use this account.'
      : null,
  });
  signal.addEventListener('abort', () => signIns.stop(), { once: true });
  const sessions = new SessionWorker({
    client, adapters: deps.adapters, dataDir: cfg.dataDir, repoIds: cfg.repoIds, env: deps.env, allowApiKey: cfg.allowApiKey,
    secrets: deps.secrets, runnerName: cfg.name, log, controlPlaneUrl: cfg.controlPlaneUrl, claudeDir,
  });
  const looks = new LookWorker({ client, adapters: deps.adapters, dataDir: cfg.dataDir, repoIds: cfg.repoIds, allowApiKey: cfg.allowApiKey, log });
  // Secrets set or deleted in Settings; the hello says which of the servers' names this runner's environment has.
  const secrets = async () => {
    const used = await applyPendingSecrets({ client, store: deps.secrets, log });
    const have = used.filter(n => deps.env[n]);
    if (have.join() === envNames.join()) return;
    envNames = have;
    greeted = false;
  };
  // A test of a connector may wait most of a minute for its server, so its answer is not awaited here.
  const connectors = async () => {
    await takeConnectorRequests({
      client, store: deps.secrets, values: { env: deps.env, secrets: deps.secrets, runner: cfg.name }, local: deps.localAgents ?? localAgents(), log,
    });
  };
  const makers = () => followMakers({ client, known: state.makers, adapters: deps.adapters, adapter: deps.makerAdapter ?? makerAdapter(deps.secrets), onChange: () => { greeted = false; } });
  const codexUpdates = () => takeCodexUpdates({
    client, codex: deps.adapters.codex, busy: () => state.phaseRunning.size > 0 || sessions.busy() || looks.busy(), onUpdated: () => { greeted = false; models = null; }, log,
  });
  while (!signal.aborted) {
    await codexUpdates().catch(e => log(`codex update: ${e instanceof Error ? e.message : String(e)}`));
    // Before the secrets, so a maker that shows here has its key by the hello.
    await makers().catch(e => log(`makers: ${e instanceof Error ? e.message : String(e)}`));
    await secrets().catch(e => log(`secrets: ${e instanceof Error ? e.message : String(e)}`));
    await connectors().catch(e => log(`connectors: ${e instanceof Error ? e.message : String(e)}`));
    await desktop().catch(e => log(`desktop app: ${e instanceof Error ? e.message : String(e)}`));
    await hello();
    await cleanup();
    await signIns.poll().catch(e => log(`sign-ins: ${e instanceof Error ? e.message : String(e)}`));
    await sessions.poll().catch(e => log(`sessions: ${e instanceof Error ? e.message : String(e)}`));
    await looks.poll().catch(e => log(`look for lessons: ${e instanceof Error ? e.message : String(e)}`));
    let claimed: Claim | null = null;
    if (state.phaseRunning.size < cfg.maxActiveJobs) {
      try {
        claimed = await client.claim(cfg.repoIds);
      } catch (e) {
        log(`claim failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (claimed && !drives.has(claimed.job.id)) {
      const id = claimed.job.id;
      log(`claimed ${claimed.job.ticketKey} (${id}) at ${claimed.job.status}/${claimed.job.phase}, generation ${claimed.generation}`);
      if (!repoWebs[claimed.repo.id]) {
        // The job page links commits, pull requests and the branch to the repo's page; the next hello tells it where that is.
        const web = await repoWebOf(claimed.repo.profile).catch(() => null);
        if (web) { repoWebs[claimed.repo.id] = web; greeted = false; }
      }
      drives.set(id, driveJob(deps, claimed, signal, state).catch(e => log(`job ${id}: ${String(e)}`)).finally(() => drives.delete(id)));
      continue;
    }
    await sleep(cfg.pollSeconds * 1000, signal);
  }
  for (const live of state.sessions.values()) await live.session.interrupt().catch(() => {});
  await sessions.closeAll();
  await looks.close();
  await state.previews.stopAll();
  await Promise.all(drives.values());
}
