import { redact, PR_COMMENT_BODY_MAX, type JobState, type PrComment, type PrReplyResult, type RepoProfile } from '@runner-next/core';
import { changedFiles, fetchOrigin, headSha, isAncestor, porcelainStatus } from './git.js';
import { underForbidden } from './verify.js';

export interface CodeHost {
  readonly type: string;
  /** Checks the credential and write access before any agent turn; throws CodeHostError. */
  verify(): Promise<void>;
  push(a: { worktree: string; branch: string }): Promise<void>;
  /** Brings one ref from origin into the person's repository, signed in as the push is. */
  fetch(a: { repoPath: string; ref: string }): Promise<void>;
  /** The branch's head on the code host, fetched into the worktree's repository; null when the branch is not there. */
  remoteHead(a: { worktree: string; branch: string }): Promise<string | null>;
  openPullRequest(a: { branch: string; base: string; title: string; body: string }): Promise<{ url: string }>;
  /** Whether the pull request a follow-up round would add to can still take commits. */
  pullRequestState(url: string): Promise<'open' | 'merged' | 'closed'>;
  updatePullRequest(a: { url: string; body: string }): Promise<void>;
  /** Open and resolved review threads, newest first, without those the runner's own token started. */
  pullRequestComments(url: string): Promise<PrComment[]>;
  /** Replies in thread `id`; `resolve` marks it fixed where the host can; `quote` is the comment, for a host whose conversation comments have no threads. */
  replyToPrComment(a: { url: string; id: string; body: string; resolve: boolean; quote?: string }): Promise<void>;
}

/** Keeps the branch in the local repository; the "pull request" is the branch itself. */
export class LocalCodeHost implements CodeHost {
  readonly type = 'local';
  async verify(): Promise<void> {}
  async push(): Promise<void> {}
  async fetch(a: { repoPath: string; ref: string }): Promise<void> {
    await fetchOrigin(a.repoPath, a.ref);
  }
  async remoteHead(): Promise<null> {
    return null;
  }
  async openPullRequest(a: { branch: string }): Promise<{ url: string }> {
    return { url: `local://${a.branch}` };
  }
  async pullRequestState(): Promise<'open'> {
    return 'open';
  }
  async updatePullRequest(): Promise<void> {}
  async pullRequestComments(): Promise<PrComment[]> {
    return [];
  }
  async replyToPrComment(): Promise<void> {}
}

interface PrParts {
  ticketKey: string; ticket: string | null; jobId: string; plan: string | null; verification: string | null;
  review?: string | null; uiCheck?: string | null; headCommit?: string | null;
  /** What the operator asked for in each round after the first push. */
  followUps?: Array<{ round: number; body: string }>;
}

function json<T>(s: string | null | undefined): T | null {
  try { return s ? JSON.parse(s) as T : null; } catch { return null; }
}

const TITLE_MAX = 120;
/** Azure DevOps keeps 3,999 characters of a description. */
const BODY_MAX = 3_800;
const SUMMARY_MAX = 1_500;
const FOLLOW_UP_MAX = 600;
/** A preview on the runner's machine means nothing to a reviewer. */
const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/;
const RUNNER_CHECKS = new Set(['setup_restored', 'worktree_clean', 'forbidden_paths']);
const MARKS = { met: '✓', not_met: '✗', not_checked: '–' } as const;

function firstSentence(text: string | undefined): string | undefined {
  const line = text?.trim().split('\n')[0] ?? '';
  return line.split(/(?<=[.!?])\s/)[0]!.replace(/[\s.:;,]+$/, '') || undefined;
}

/**
 * The repo's title format filled with the ticket key and the Jira summary, or the plan summary's first sentence when
 * the ticket has none; the key alone only when there is neither.
 */
/** The keys a job's pull request title starts with: its own, then the ones it also covers (plan 64). */
export function ticketKeys(job: Pick<JobState, 'ticketKey' | 'alsoCovers'>): string {
  return [job.ticketKey, ...job.alsoCovers].join(', ');
}

export function pullRequestTitle(ticketKey: string, ticket: string | null, format = '{key}: {summary}', plan: string | null = null): string {
  const summary = json<{ summary?: string }>(ticket)?.summary?.trim() || firstSentence(json<{ summary?: string }>(plan)?.summary);
  if (!summary) return ticketKey;
  const title = format.replace('{key}', ticketKey).replace('{summary}', summary);
  if (title.length <= TITLE_MAX) return title;
  const space = title.lastIndexOf(' ', TITLE_MAX);
  return title.slice(0, space > TITLE_MAX / 2 ? space : TITLE_MAX);
}

function took(ms: number): string {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

function cutAtWord(p: string, max: number): string {
  if (p.length <= max) return p;
  const cut = p.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 0)).trimEnd()} …`;
}

function same(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

type Mark = keyof typeof MARKS;
interface UiCheck { commit?: string; url?: string; environment?: string; checkedAt?: string; criteria?: Array<{ criterion: string; status: string }> }

/**
 * Each acceptance criterion with the review's verdict on it, replaced by the browser check's result where the browser
 * checked it. The review lists criteria in plan order, so a reworded criterion is matched by position.
 */
function criteriaMarks(planCriteria: string[], review: Array<{ criterion: string; status: Mark }>, ui: UiCheck | null): Array<{ criterion: string; mark: Mark }> {
  const list = planCriteria.length ? planCriteria : review.map(r => r.criterion);
  return list.map((criterion, i) => {
    const browser = ui?.criteria?.find(c => same(c.criterion, criterion))?.status;
    if (browser === 'passed') return { criterion, mark: 'met' };
    if (browser === 'failed') return { criterion, mark: 'not_met' };
    const reviewed = review.find(r => same(r.criterion, criterion)) ?? (review.length === list.length ? review[i] : undefined);
    return { criterion, mark: reviewed?.status ?? 'not_checked' };
  });
}

function bullets(items: string[], shown: number): string[] {
  const rest = items.length - shown;
  return [...items.slice(0, shown).map(i => `- ${i}`), ...(rest > 0 ? [`- and ${rest} more`] : [])];
}

/**
 * The pull request description: the ticket, the plan summary and steps, each acceptance criterion's result, the
 * checks, the browser check of the pushed commit (one line saying it is left out when it checked an earlier commit) and the follow-up rounds. Over Azure's limit, the criteria are cut
 * first, then the steps, then the summary to its first paragraph.
 */
export function pullRequestBody(p: PrParts): string {
  const ticket = json<{ url?: string; summary?: string; also?: Array<{ key: string; url: string; summary: string }> }>(p.ticket);
  const plan = json<{ summary?: string; steps?: Array<{ title: string; files?: string[] }>; acceptanceCriteria?: string[] }>(p.plan);
  const review = json<{ acceptance?: Array<{ criterion: string; status: Mark }> }>(p.review);
  const verification = json<{ checks?: Array<{ name: string; exitCode: number; durationMs?: number; timedOut?: boolean }> }>(p.verification);
  const ui = json<UiCheck>(p.uiCheck);
  const current = ui && ui.commit === p.headCommit ? ui : null;

  const paragraphs = (plan?.summary ?? '').trim().split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
  const steps = (plan?.steps ?? []).map(s => {
    const n = s.files?.length ?? 0;
    return n ? `${s.title} — ${n} file${n === 1 ? '' : 's'}` : s.title;
  });
  const criteria = criteriaMarks(plan?.acceptanceCriteria ?? [], review?.acceptance ?? [], current).map(c => `${MARKS[c.mark]} ${c.criterion}`);
  const checks = (verification?.checks ?? []).filter(c => !RUNNER_CHECKS.has(c.name)).map(c => {
    const result = c.timedOut ? 'timed out' : c.exitCode === 0 ? 'passed' : `failed (exit code ${c.exitCode})`;
    return `- \`${c.name}\`: ${result}${c.durationMs ? ` in ${took(c.durationMs)}` : ''}`;
  });
  const browser = (current?.criteria ?? []).filter(c => c.status !== 'code_level');
  const footer = `Runner Next job ${p.jobId}`;

  const render = (o: { criteria: number; steps: number; paragraphs: number }): string => {
    const own = ticket?.url ? `[${p.ticketKey}](${ticket.url})${ticket.summary ? `: ${ticket.summary}` : ''}` : `Ticket: ${p.ticketKey}`;
    const lines: string[] = ticket?.also?.length ? [`- ${own}`, ...ticket.also.map(t => `- [${t.key}](${t.url}): ${t.summary}`), ''] : [own, ''];
    if (paragraphs.length) lines.push('## Summary', '', cutAtWord(paragraphs.slice(0, o.paragraphs).join('\n\n'), SUMMARY_MAX), '');
    if (steps.length) lines.push('## What changed', '', ...bullets(steps, o.steps), '');
    if (criteria.length) lines.push('## Acceptance criteria', '', ...bullets(criteria, o.criteria), '');
    if (checks.length) lines.push('## Checks', '', ...checks, '');
    if (ui && !current) {
      lines.push('## Browser check', '', `Left out: the browser check was of an earlier commit${ui.commit ? ` (${ui.commit.slice(0, 7)})` : ''}, not the pushed one.`, '');
    } else if (current && browser.length) {
      const where = [current.environment ? `on ${current.environment}` : '', current.url && !LOCAL_URL.test(current.url) ? `(${current.url})` : ''].filter(Boolean).join(' ');
      const when = current.checkedAt ? `, ${current.checkedAt.slice(0, 10)} ${current.checkedAt.slice(11, 16)} UTC` : '';
      const passed = browser.filter(c => c.status === 'passed').length;
      lines.push('## Browser check', '', `${passed} of ${browser.length} criteria passed${where ? ` ${where}` : ''}${when}.`, '');
    }
    for (const f of p.followUps ?? []) lines.push(`## Follow-up ${f.round}`, '', cutAtWord(f.body.trim() || 'Review comments from the pull request.', FOLLOW_UP_MAX), '');
    return `${lines.join('\n')}\n${footer}`;
  };

  const o = { criteria: criteria.length, steps: steps.length, paragraphs: 2 };
  const fits = () => render(o).length <= BODY_MAX;
  while (!fits() && o.criteria > 0) o.criteria--;
  while (!fits() && o.steps > 0) o.steps--;
  if (!fits()) o.paragraphs = 1;
  const body = render(o);
  if (body.length <= BODY_MAX) return body;
  const room = BODY_MAX - footer.length - 3;
  return `${body.slice(0, room)}\n…\n${footer}`;
}

export type PushOutcome =
  | { ok: true; prUrl: string }
  | { ok: false; reason: 'head_moved' | 'dirty_worktree' | 'forbidden_paths' | 'push_failed' | 'branch_moved'; detail: string };

export async function runPush(deps: { host: CodeHost }, a: { worktree: string; job: JobState; profile: RepoProfile; title: string; body: string }): Promise<PushOutcome> {
  const head = await headSha(a.worktree);
  if (head !== a.job.headCommit) return { ok: false, reason: 'head_moved', detail: `worktree HEAD ${head} is not the approved commit ${a.job.headCommit}` };
  const status = await porcelainStatus(a.worktree);
  if (status.trim() !== '') return { ok: false, reason: 'dirty_worktree', detail: status.trim() };
  const forbidden = (await changedFiles(a.worktree, a.job.baseCommit!)).filter(f => underForbidden(f, a.profile.forbiddenPaths));
  if (forbidden.length > 0) return { ok: false, reason: 'forbidden_paths', detail: forbidden.join('\n') };

  const branch = a.job.branch!;
  try {
    // Commits pushed to the pull request branch from elsewhere would be lost or rejected; the operator decides.
    const remote = await deps.host.remoteHead({ worktree: a.worktree, branch });
    if (remote && !(await isAncestor(a.worktree, remote, head))) return { ok: false, reason: 'branch_moved', detail: remote };
    await deps.host.push({ worktree: a.worktree, branch });
    // A follow-up round adds commits to the branch, so the pull request it already has shows them.
    if (a.job.followUps.length > 0 && a.job.prUrl) {
      await deps.host.updatePullRequest({ url: a.job.prUrl, body: a.body });
      return { ok: true, prUrl: a.job.prUrl };
    }
    const pr = await deps.host.openPullRequest({
      branch, base: a.job.baseBranch ?? a.profile.defaultBase, title: a.title, body: a.body,
    });
    return { ok: true, prUrl: pr.url };
  } catch (e) {
    return { ok: false, reason: 'push_failed', detail: redact(e instanceof Error ? e.message : String(e)) };
  }
}

/**
 * After a round that took review comments is pushed, one reply in each of their threads with the agent's answer; an
 * addressed one is marked fixed where the host can. Null when the round sent none or the operator turned replies off.
 * A reply that fails is recorded and does not fail the push.
 */
export async function replyToPrComments(host: CodeHost, job: JobState): Promise<{ round: number; replies: PrReplyResult[] } | null> {
  const round = job.prCommentRounds.at(-1);
  if (!round || round.round !== job.followUps.length + 1 || !round.reply || round.replies !== null || !job.prUrl || !job.headCommit) return null;
  const replies: PrReplyResult[] = [];
  for (const c of round.comments) {
    const a = round.answers.find(x => x.id === c.id);
    if (!a) continue;
    const said = a.outcome === 'addressed' ? `Fixed in ${job.headCommit.slice(0, 7)}: ${a.note}` : `Not changed: ${a.note}`;
    try {
      await host.replyToPrComment({ url: job.prUrl, id: c.id, body: said.slice(0, PR_COMMENT_BODY_MAX), resolve: a.outcome === 'addressed', quote: c.body });
      replies.push({ id: c.id, ok: true });
    } catch (e) {
      replies.push({ id: c.id, ok: false, detail: redact(e instanceof Error ? e.message : String(e)).slice(0, 500) });
    }
  }
  return { round: round.round, replies };
}
