import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { agentFor, awaitsOperatorCheck, templateFor, unsentPrComments, parseEntry, phaseEntry, resolveEnvironment, type ActionName, type Environment, type JobConfig, type JobState, type PhaseAgent, type PortHolder, type ProviderName } from '@runner-next/core';
import { api, fileObjectUrl, uploadFile, uploadObjectUrl, type ActivityItem, type Command, type JobCard, type JobView, type OperatorComment, type StoredEvent } from '../lib/api';
import { useJobs } from '../lib/useJobs';
import type { Stop } from '../lib/transcript';
import { StopNotice } from '../components/StopNotice';
import { JobLessons } from '../components/LessonCard';
import { operatorCheckNotice } from '../lib/stop-notice';
import { inAppWords } from '../lib/desktop';
import { proof, type ProofItem } from '../lib/proof';
import { Diff } from '../components/JobList';
import { JobSidebar } from '../components/JobSidebar';
import { streamJob } from '../lib/sse';
import { TITLES } from '../lib/board';
import { useMedia } from '../lib/media';
import { ActionBar, ProofLine } from '../components/ActionBar';
import { branchHref, LinksContext, ticketHref, type Links } from '../lib/links';
import { replace } from '../lib/router';
import { type FixOffer, ActivityStream, browserChecks, DownloadTimeline, operatorMessages, Timeline } from '../components/Activity';
import { PlanView } from '../components/PlanView';
import { TerminalPanel } from '../components/TerminalPanel';
import { ChangesView, type ChangeSet, type CommentsProps } from '../components/ChangesView';
import { EvidenceView, failuresToFixRoute } from '../components/EvidenceView';
import { TicketView, type Downloads } from '../components/TicketView';
import { AppsBar, useCheckWhenUp } from '../components/AppsBar';
import { OperatorCheck } from '../components/OperatorCheck';
import { stopHolderThen } from '../lib/stop-holder';
import { EndedBanner, PrGateBanner, hasPullRequest } from '../components/PrGate';
import { PrComments } from '../components/PrComments';
import { EDITORS, editorLink, loadEditor, saveEditor, type Editor } from '../lib/editor';
import { SkillsUsed } from '../components/SkillsUsed';
import { Button, Chevron, ErrorText, Section, StatusBadge, Switch, inputClass } from '../components/ui';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../components/shadcn/dropdown-menu';
import { Sheet as ShSheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../components/shadcn/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/shadcn/tabs';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '../components/shadcn/resizable';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/shadcn/tooltip';
import { cn } from '../lib/utils';
import { ModelPicker } from '../components/ModelPicker';
import { QuestionPicker } from '../components/QuestionPicker';
import { DomainRequest } from '../components/DomainRequest';
import { Composer } from '../components/Composer';
import { useModels, CODEX_NO_SUBAGENTS } from '../lib/models';
import type { AgentModels } from '../lib/api';
import { useScrollFade } from '../lib/scroll-fade';
import { phaseStates, type PhaseState } from '../lib/phase-states';
import { workState } from '../lib/work-state';
import { useTheme } from '../lib/theme';

const NO_PREVIEWS: JobState['previews'] = {};

type Tab = 'activity' | 'plan' | 'changes' | 'evidence' | 'comments' | 'ticket' | 'terminal' | 'config' | 'timeline';

export function JobPage({ id, file }: { id: string; file?: string }) {
  const models = useModels();
  const [view, setView] = useState<JobView | null>(null);
  const [events, setEvents] = useState<StoredEvent[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [plan, setPlan] = useState<{ content: string; revision: number } | null>(null);
  const [changes, setChanges] = useState<{ artifactId: string; set: ChangeSet } | null>(null);
  const [comments, setComments] = useState<OperatorComment[]>([]);
  const diffId = useRef<string | null>(null);
  // The plan revision before the latest, for the Plan tab's "What changed"; and a file the plan asked the Changes tab to open.
  const [previousPlan, setPreviousPlan] = useState<string | null>(null);
  const previousPlanId = useRef<string | null>(null);
  const [focusFile, setFocusFile] = useState<{ path: string; at: number } | null>(null);
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [ticket, setTicket] = useState<{ context: string | null; text: string | null } | null>(null);
  const ticketLoaded = useRef(false);
  const evidenceIds = useRef<Record<string, string>>({});
  const [verifyCommands, setVerifyCommands] = useState<string[]>([]);
  const [repoEnvs, setRepoEnvs] = useState<{ environments: Environment[]; defaultEnvironment?: string }>({ environments: [] });
  const [repoName, setRepoName] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor>(loadEditor);
  const wide = useMedia('(min-width: 1024px)');
  const xl = useMedia('(min-width: 1280px)');
  const [tab, setTab] = useState<Tab | null>(null);
  const [sheet, setSheet] = useState<'approve' | 'more' | 'steps' | null>(null);
  const [theme, setTheme] = useTheme();
  const { jobs, cards } = useJobs(5000);

  // A changed file's link in the chat (plan 51); the address is put back so the same link works again.
  useEffect(() => {
    if (!file || !changes) return;
    setFocusFile({ path: file, at: Date.now() });
    setTab('changes');
    replace(`/jobs/${encodeURIComponent(id)}`);
  }, [file, changes, id]);

  const refresh = useCallback(async () => {
    const [v, artifacts, cs] = await Promise.all([api.job(id), api.artifacts(id), api.comments(id)]);
    setView(v);
    setComments(cs);
    const plans = artifacts.filter(a => a.kind === 'plan');
    const latest = plans.at(-1);
    if (latest) {
      const a = await api.artifact(latest.artifactId);
      setPlan({ content: a.content, revision: a.revision });
    }
    const before = plans.at(-2);
    if (before && previousPlanId.current !== before.artifactId) {
      previousPlanId.current = before.artifactId;
      setPreviousPlan((await api.artifact(before.artifactId)).content);
    }
    for (const kind of ['implementation_report', 'review', 'verification', 'ui_check']) {
      const latestOfKind = artifacts.filter(a => a.kind === kind).at(-1);
      if (latestOfKind && evidenceIds.current[kind] !== latestOfKind.artifactId) {
        evidenceIds.current[kind] = latestOfKind.artifactId;
        const a = await api.artifact(latestOfKind.artifactId);
        setEvidence(e => ({ ...e, [kind]: a.content, ...(kind === 'ui_check' ? { ui_check_id: latestOfKind.artifactId } : {}) }));
      }
    }
    if (!ticketLoaded.current) {
      ticketLoaded.current = true;
      const latestOf = (kind: string) => artifacts.filter(a => a.kind === kind).at(-1);
      const [context, text] = await Promise.all([latestOf('ticket_context'), latestOf('ticket')].map(a => a ? api.artifact(a.artifactId).then(x => x.content) : null));
      setTicket({ context: context ?? null, text: text ?? null });
    }
    const diff = artifacts.filter(a => a.kind === 'diff').at(-1);
    if (diff && diffId.current !== diff.artifactId) {
      diffId.current = diff.artifactId;
      const a = await api.artifact(diff.artifactId);
      setChanges({ artifactId: diff.artifactId, set: JSON.parse(a.content) as ChangeSet });
    }
  }, [id]);

  useEffect(() => {
    if (!view?.job.repoId) return;
    api.repos().then(rs => {
      const repo = rs.find(r => r.id === view.job.repoId);
      setVerifyCommands(repo?.profile.verify.map(v => v.name) ?? []);
      setRepoName(repo?.name ?? null);
      setRepoEnvs({ environments: repo?.profile.environments ?? [], defaultEnvironment: repo?.profile.defaultEnvironment });
    }).catch(() => {});
  }, [view?.job.repoId]);

  useEffect(() => {
    let stop = () => {};
    let live = true;
    (async () => {
      try {
        const [evs, acts] = await Promise.all([api.events(id), api.activity(id), refresh()]);
        if (!live) return;
        setEvents(evs);
        setActivity(acts);
        const lastActivity = acts.at(-1)?.seq ?? 0;
        stop = streamJob(id, evs.at(-1)?.seq ?? 0, {
          onEvent: e => { setEvents(prev => prev.some(p => p.seq === e.seq) ? prev : [...prev, e]); void refresh().catch(() => {}); },
          onActivity: a => { if (a.seq > lastActivity) setActivity(prev => prev.some(p => p.seq === a.seq) ? prev : [...prev, a]); },
          onState: setConnected,
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => { live = false; stop(); };
  }, [id, refresh]);

  const send = useCallback(async (command: Command) => {
    setError(null);
    try {
      await api.command(id, command);
      if (command.type === 'attach') setTab('terminal');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e));
    }
  }, [id, refresh]);

  /** Adds a ticket at the plan approval; a refusal is thrown to the menu, which shows it beside the key. */
  const addTicket = useCallback(async (key: string) => {
    await api.addTicket(id, key);
    await refresh();
  }, [id, refresh]);

  /** For the chat box and a picker that must stay open: a refused command shows on the page and is thrown on, so the text stays. */
  const commandOrThrow = useCallback(async (command: Command) => {
    setError(null);
    try {
      await api.command(id, command);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e));
      throw e;
    }
  }, [id, refresh]);
  /** "Stop it and retry": the other job's app that holds the port is stopped, then this job's command goes out. */
  const stopHolderAnd = useCallback(async (holder: PortHolder, then: Command) => {
    setError(null);
    try {
      await stopHolderThen(api.command, holder, id, then);
    } catch (e) {
      setError(e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e));
    }
    await refresh();
  }, [id, refresh]);
  // Run and check in Chrome: the page remembers to open the check once the started apps are up, wherever the bar is drawn.
  const checkWhenUp = useCheckWhenUp(view?.job.previews ?? NO_PREVIEWS, view?.allowedActions.includes('attach') ?? false, () => { void send({ type: 'attach', purpose: 'ui_check' }); });
  const sendOrThrow = useCallback(async (body: string) => commandOrThrow({ type: 'message', body }), [commandOrThrow]);
  const uploadForChat = useCallback(async (file: File) => {
    try {
      return (await uploadFile(id, file)).id;
    } catch (e) {
      throw new Error(e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e));
    }
  }, [id]);

  const runs = view?.phaseRuns;
  const phaseLabel = useMemo(() => (runId: string) => {
    const r = runs?.find(x => x.id === runId);
    if (!r) return 'Phase';
    const ms = r.endedAt ? Date.parse(r.endedAt) - Date.parse(r.startedAt) : 0;
    return `${TITLES[r.phaseId] ?? r.phaseId} · attempt ${r.attemptNo}${ms >= 1000 ? ` · ${duration(ms)}` : ''}`;
  }, [runs]);
  const messages = useMemo(() => operatorMessages(events), [events]);
  const checks = useMemo(() => browserChecks(events), [events]);
  const jobStatus = view?.job.status;
  const stoppedBy = useMemo(() => (runId: string | null): Stop | null => {
    if (jobStatus === 'cancelled') return 'cancelled';
    if (jobStatus === 'done') return 'stopped';
    const r = runId ? runs?.find(x => x.id === runId) : undefined;
    return r && r.state !== 'running' ? 'stopped' : null;
  }, [runs, jobStatus]);

  if (!view) return <div className="p-4"><ErrorText error={error} />{!error && <p className="text-sm text-ink-500">Loading…</p>}</div>;
  const { job, allowedActions } = view;
  const template = templateFor(job);
  const phases = template.phases.filter(p => p.kind !== 'gate').map(p => p.id);
  const can = (a: string) => allowedActions.includes(a as never);
  const planApproval = [...events].reverse().find(e => e.event.type === 'gate.decided' && (e.event as { gate: string }).gate === 'plan');
  const approvedWithoutBlockers = planApproval?.event.actor.id === 'plan_update';
  const pendingQuestion = [...events].reverse().find(e => e.event.type === 'question.asked')?.event as { questionId: string; question: string; options: string[]; domain?: { host: string } } | undefined;
  const verification = (() => { try { return evidence.verification ? (JSON.parse(evidence.verification) as { status: string }).status : null; } catch { return null; } })();
  const working = job.status === 'running' && template.phases.find(p => p.id === job.phase)?.kind === 'agent';
  const card = cards[job.id] ?? NO_CARD;
  const workNow = workState(job, events);
  const work = workNow && { ...workNow, tool: job.status === 'running' && card.now ? card.now.tool === 'runner_check' ? card.now.target : `${card.now.tool}${card.now.target ? ` ${card.now.target}` : ''}` : null };
  const title = card.title ?? job.ticketKey;
  const atPrGate = job.status === 'waiting' && job.gate === 'pr_gate';
  const ended = job.status === 'done' || job.status === 'cancelled';
  const gateOpen = can('decideGate') && !!job.gate && !atPrGate && !!view.gateSubject;
  const summary: ProofItem[] = job.gate === 'push_gate' ? proof(evidence, job.headCommit, job.uiCheckSkippedBy)
    : job.gate === 'plan' ? [{ ok: null, text: `Plan revision ${job.planRevision}${job.planReadiness === 'needs_decision' ? ' · has decisions for you' : ''}` }] : [];
  const status = working ? `Working · ${TITLES[job.phase ?? ''] ?? job.phase}` : job.status === 'waiting' ? `Waiting for you · ${TITLES[job.gate ?? ''] ?? job.gate ?? ''}`
    : job.status === 'paused' ? 'Paused' : awaitsOperatorCheck(job) ? inAppWords('Waiting for you · check it in your Chrome') : job.status === 'needs_input' ? 'Stopped: needs your input' : job.status === 'done' ? 'Done' : job.status === 'cancelled' ? 'Cancelled' : job.status === 'queued' ? 'Queued for a runner' : '';

  // Review comments get their own section, so a long review never pushes the chat out of view.
  const showComments = hasPullRequest(job) && (atPrGate || job.prCommentRounds.length > 0);
  const unsentComments = atPrGate ? unsentPrComments(job).length : 0;
  const tabs: Array<{ id: Tab; label: string; icon: string; badge?: ReactNode }> = [
    { id: 'activity', label: 'Chat', icon: 'M4 5h16v11H9l-5 4z', badge: work ? <Dot tone="bg-blue-500 animate-pulse" /> : null },
    { id: 'plan', label: 'Plan', icon: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01', badge: job.gate === 'plan' ? <Dot tone="bg-amber-500" /> : null },
    { id: 'changes', label: 'Changes', icon: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9', badge: changes ? <Count n={changes.set.files.length} /> : null },
    { id: 'evidence', label: 'Evidence', icon: 'M12 3l8 4v5c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V7zM9 12l2 2 4-4', badge: verification ? <Dot tone={verification === 'pass' ? 'bg-emerald-500' : 'bg-rose-500'} /> : null },
    ...(showComments ? [{ id: 'comments' as const, label: 'Review comments', icon: '', badge: unsentComments > 0 ? <Count n={unsentComments} /> : null }] : []),
    { id: 'ticket', label: 'Ticket', icon: '' },
    { id: 'terminal', label: 'Terminal', icon: 'M4 17l6-6-6-6M12 19h8', badge: job.terminal ? <Dot tone="bg-emerald-500" /> : null },
    { id: 'config', label: 'Config', icon: '' },
    { id: 'timeline', label: 'Timeline', icon: '' },
  ];
  const sideTabs = wide ? tabs.filter(t => t.id !== 'activity') : tabs;
  const defaultTab: Tab = wide ? (job.gate === 'push_gate' ? 'evidence' : 'plan') : 'activity';
  const current: Tab = tab && sideTabs.some(t => t.id === tab) ? tab : defaultTab;

  const environment = resolveEnvironment(repoEnvs, job.config.environment);
  const switchEnvironment = can('configure') ? (name: string) => { void send({ type: 'configure', config: { environment: name } }); } : undefined;
  // The environment leaves the browser check to the operator: the apps bar sits under that heading, with the skip beside it.
  const operatorCheck = awaitsOperatorCheck(job);
  const skip = operatorCheck && can('skipUiCheck') ? <Button onClick={() => void send({ type: 'skipUiCheck' })}>Continue without a browser check</Button> : null;
  const apps = environment && (Object.keys(job.previews).length > 0 || can('previewStart'))
    ? <AppsBar environment={environment} environments={repoEnvs.environments.map(e => e.name)} previews={job.previews} changedFiles={changes?.set.files.map(f => f.path) ?? []}
        canStart={can('previewStart')} canStop={can('previewStop')} canCheck={can('attach')} check={checkWhenUp} jobs={jobs} send={send}
        onStopAndRetry={(holder, app) => void stopHolderAnd(holder, { type: 'previewStart', app })}
        {...(switchEnvironment ? { onSwitchEnvironment: switchEnvironment } : {})}
        {...(operatorCheck ? { onRunAndCheck: () => { void send({ type: 'attach', purpose: 'ui_check' }); } } : {})} extra={skip} />
    : null;
  const preview = operatorCheck ? null : apps;
  // Retry would only ask the runner again, and an operator environment answers the same; it stays for a job switched to an automatic one.
  const barActions = operatorCheck && environment?.browserCheck === 'operator' ? allowedActions.filter(a => a !== 'retry') : allowedActions;
  const operatorBlock = operatorCheck && <OperatorCheck environment={environment?.name ?? null} notice={operatorCheckNotice(job)}>{apps ?? skip}</OperatorCheck>;
  // After the push the job waits here with its working copy kept; once it ends, the copy goes and the record stays.
  const outcome = atPrGate
    ? <PrGateBanner job={job} canComplete={can('decideGate') && !!view.gateSubject} canCancel={can('cancel')}
        onComplete={() => send({ type: 'decideGate', gate: 'pr_gate', decision: 'approve', subject: view.gateSubject!, note: '' })}
        onCancel={() => send({ type: 'cancel' })} />
    : ended ? (
      <>
        <EndedBanner job={job} workingCopy={view.workingCopy} />
        {environment && <p className="px-1 text-xs text-ink-500">Apps cannot run on a finished job: they need the working copy.</p>}
      </>
    ) : null;
  const attention = (
    <>
      {job.gate === 'push_gate' && job.trustedInputsChanged.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[13px]">
          <p className="font-medium text-ink-900">This change edits files that decide what verification proves, so it needs your approval{job.config.autoPush ? ' even on autopilot' : ''}:</p>
          <ul className="mt-1 list-disc pl-5 font-mono text-xs text-amber-700">{job.trustedInputsChanged.map(f => <li key={f}>{f}</li>)}</ul>
        </div>
      )}
      {can('answer') && job.pendingQuestionId && pendingQuestion?.questionId === job.pendingQuestionId && pendingQuestion.domain && (
        <DomainRequest host={pendingQuestion.domain.host} question={pendingQuestion.question} repoName={repoName ?? 'this repo'}
          allow={async scope => { await api.addAllowedDomain(pendingQuestion.domain!.host, scope === 'repo' ? job.repoId : undefined); }}
          answer={answer => send({ type: 'answer', questionId: job.pendingQuestionId!, answer })} />
      )}
      {can('answer') && job.pendingQuestionId && pendingQuestion?.questionId === job.pendingQuestionId && !pendingQuestion.domain && (
        <AnswerBox question={pendingQuestion.question} options={pendingQuestion.options}
          onAnswer={answer => send({ type: 'answer', questionId: job.pendingQuestionId!, answer })} />
      )}
      {operatorBlock}
      {unsentComments > 0 && current !== 'comments' && (
        <div role="region" aria-label="Review comments to send" className="flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px]">
          <span className="min-w-0 flex-1 text-ink-900">{unsentComments === 1 ? '1 review comment' : `${unsentComments} review comments`} on the pull request not sent to Fix</span>
          <Button className="h-7" onClick={() => setTab('comments')}>Review them</Button>
        </div>
      )}
      <StopNotice job={job} jobs={jobs} {...(can('retry') ? { onStopAndRetry: (holder: PortHolder) => void stopHolderAnd(holder, { type: 'retry' }) } : {})} />
      {/* Read again when the job moves on, so a lesson proposed in the last phase shows. */}
      <JobLessons key={`${job.status}/${job.phase ?? ''}`} jobId={job.id} />
      <ErrorText error={error} />
    </>
  );
  // The pill changes the model of the phase in progress (or the job's, between phases); the runner switches at the agent's next turn.
  const pillPhase = template.phases.find(p => p.id === job.phase && p.kind === 'agent') ?? null;
  const pillValue: PhaseAgent = pillPhase ? agentFor(job, pillPhase) : { provider: job.config.provider, model: job.config.model };
  const modelPill = can('configure')
    ? <ModelPicker label={pillPhase ? `Model for ${pillPhase.id}` : 'Model for the job'} agents={models} value={pillValue}
        liveProvider={job.status === 'running' && pillPhase ? pillValue.provider : undefined}
        className="h-6 rounded-full border-ink-300 bg-ink-100 px-2 text-xs text-ink-600"
        onChange={c => {
          if (!c) return;
          void send({ type: 'configure', config: pillPhase
            ? { phaseModels: { ...job.config.phaseModels, [pillPhase.id]: phaseEntry(job.config.provider, c)! } }
            : { provider: c.provider, model: c.model } });
        }} />
    : null;
  const failuresRoute = failuresToFixRoute(job, allowedActions);
  const sendFailuresToFix = failuresRoute && (async (body: string) => {
    setError(null);
    try {
      if (failuresRoute === 'detach_first') await api.command(id, { type: 'detach' });
      await api.command(id, { type: 'sendBackToFix', body });
    } catch (e) {
      setError(e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e));
    }
    await refresh();
  });
  /** A failed save is thrown on, so the comment box keeps the text. */
  const commentAction = (act: () => Promise<unknown>, rethrow = false) => async () => {
    setError(null);
    let failed: unknown = null;
    try {
      await act();
    } catch (e) {
      failed = e;
      setError(e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e));
    }
    setComments(await api.comments(id).catch(() => comments));
    if (failed && rethrow) throw failed;
  };
  const commentsProps: CommentsProps = {
    list: comments,
    canSend: can('sendBackToFix'),
    onSave: draft => commentAction(() => api.createComment(id, draft), true)(),
    onEdit: (commentId, body) => commentAction(() => api.updateComment(id, commentId, body), true)(),
    onDelete: commentId => commentAction(() => api.deleteComment(id, commentId))(),
    onSend: (commentIds, note) => commentAction(async () => { await api.command(id, { type: 'sendBackToFix', body: note, commentIds }); await refresh(); })(),
  };
  const fixOffer: FixOffer = {
    fix: can('sendBackToFix') ? change => commandOrThrow({ type: 'sendBackToFix', body: change }) : null,
    plan: can('updatePlan') ? (change, then) => commandOrThrow({ type: 'updatePlan', body: change, then }) : null,
  };
  const composer = (fixed: boolean) => (
    <Composer canSend={can('message')} onSend={(body, attachmentIds) => commandOrThrow({ type: 'message', body, ...(attachmentIds ? { attachmentIds } : {}) })}
      fixed={fixed} status={status} modelPill={modelPill} upload={uploadForChat} answersOnly={ended}
      onSendBackToFix={can('sendBackToFix') ? (body, attachmentIds) => commandOrThrow({ type: 'sendBackToFix', body, ...(attachmentIds ? { attachmentIds } : {}) }) : undefined}
      onContinue={can('continueJob') ? (body, attachmentIds) => commandOrThrow({ type: 'continueJob', body, ...(attachmentIds ? { attachmentIds } : {}) }) : undefined}
      pills={[...(modelPill ? [] : [job.config.model]), job.config.autoApprovePlan && job.config.autoPush ? 'Autopilot on' : 'Autopilot off']} />
  );

  const panels: Partial<Record<Exclude<Tab, 'activity'>, ReactNode>> = {
    ...(showComments ? {
      comments: <PrComments job={job} canSend={can('continueJob')} canRead={can('readPrComments')}
        onSend={({ ids, note, reply }) => commandOrThrow({ type: 'continueJob', body: note, prCommentIds: ids, replyOnPr: reply })}
        onRead={() => send({ type: 'readPrComments' })} />,
    } : {}),
    plan: plan
      ? <PlanView content={plan.content} revision={plan.revision} approved={job.approvedPlanRevision === job.planRevision} {...(approvedWithoutBlockers ? { approvedBy: 'no_blockers' as const } : {})}
          canRevise={can('revisePlan')} onRevise={async c => { await api.revisePlan(id, c).catch(e => setError(String(e.message))); await refresh(); }}
          {...(can('message') ? { onAnswer: sendOrThrow } : {})}
          review={evidence.review ?? null} previous={previousPlan}
          {...(changes ? { onOpenFile: (path: string) => { setFocusFile({ path, at: Date.now() }); setTab('changes'); } } : {})} />
      : <Empty>No plan yet. The analysis phase writes one.</Empty>,
    changes: changes
      ? <>
          <ChangesView key={changes.artifactId} changes={changes.set} currentHead={job.headCommit} focus={focusFile}
            {...(job.status !== 'cancelled' ? { comments: commentsProps } : {})}
            openLink={view.worktree ? (p, line) => editorLink(editor, `${view.worktree!.path}/${p}`, line) : undefined} />
          {view.worktree && <p className="mt-3 text-xs text-ink-500">
            In the editor, the change is the last commit on <span className="font-mono">{job.branch}</span>: open the Source Control Graph and click it to see every file side by side.
            The links open files from {view.worktree.runner}'s disk, so they work on that machine.
          </p>}
        </>
      : <Empty>No changes yet. They show here once verification has run.</Empty>,
    evidence: <>
      {(plan || evidence.implementation_report || evidence.verification)
        ? <EvidenceView plan={plan?.content ?? null} report={evidence.implementation_report ?? null} review={evidence.review ?? null}
            verification={evidence.verification ?? null} verifyCommands={verifyCommands} headCommit={job.headCommit} skippedBy={job.uiCheckSkippedBy} loadFile={fileObjectUrl}
            uiCheck={evidence.ui_check && evidence.ui_check_id ? { artifactId: evidence.ui_check_id, content: evidence.ui_check } : null}
            environments={repoEnvs.environments.map(e => e.name)} currentEnvironment={environment?.name ?? null} onSwitchEnvironment={switchEnvironment}
            {...(sendFailuresToFix ? { onSendFailuresToFix: (body: string) => void sendFailuresToFix(body) } : {})} />
        : <Empty>No evidence yet.</Empty>}
      {!environment && job.status === 'waiting' && job.gate === 'push_gate' && (
        <p className="mt-4 rounded-md border border-ink-200 bg-ink-50 p-3 text-xs text-ink-600">
          To run this job's app and check it in a browser, add an environment to the repo on the <a className="underline" href="#/repos">Repos</a> page:
          its name (like UAT), and for each app your usual start command and the app's fixed port.
        </p>
      )}
    </>,
    ticket: <TicketView context={ticket?.context ?? null} text={ticket?.text ?? null} downloads={downloads(events)} />,
    terminal: job.terminal
      ? <div className="space-y-2">
          <p className="text-sm font-medium text-ink-900">{job.terminal.purpose === 'ui_check' ? `UI check with Claude · started by ${job.terminal.by}` : job.terminal.purpose === 'browser_question' ? inAppWords('Claude is looking at a page in your Chrome for this phase') : `Terminal · attached by ${job.terminal.by}`}</p>
          {job.terminal.purpose === 'ui_check' && (
            <p className="text-xs text-ink-600">
              {inAppWords('Claude is checking the running apps in your Chrome (Claude in Chrome extension)')} and also shows in the Claude app as "{job.ticketKey} UI check".
              It reports to the Evidence tab when done. <span className="font-medium">Detach terminal</span> stops it.
            </p>
          )}
          <TerminalPanel jobId={job.id} />
        </div>
      : <Empty>{can('attach') ? 'No terminal is attached. Attach terminal opens the agent session here for you to drive.' : 'No terminal is attached.'}</Empty>,
    config: can('configure')
      ? <ConfigPanel config={job.config} revision={job.configRevision} environments={repoEnvs.environments.map(e => e.name)} environment={environment?.name ?? null} baseBranch={job.baseBranch} currentPhase={job.status === 'running' ? job.phase : null} agents={models}
          liveProvider={job.status === 'running' && pillPhase ? agentFor(job, pillPhase).provider : undefined}
          agentPhases={template.phases.filter(p => p.kind === 'agent').map(p => p.id)}
          onSave={config => send({ type: 'configure', config })} />
      : <ConfigSummary config={job.config} revision={job.configRevision} environment={environment?.name ?? null} baseBranch={job.baseBranch} />,
    timeline: <div className="space-y-6">
      <SkillsUsed events={events} runs={view.phaseRuns} />
      <Section title="Phase runs">
        <ul className="divide-y divide-ink-200 rounded-lg border border-ink-200 text-xs">
          {view.phaseRuns.map(r => (
            <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2">
              <span className="truncate font-mono text-ink-900">{r.phaseId} <span className="text-ink-500">#{r.attemptNo}</span></span>
              <span className={`rounded-full px-2 py-px font-medium ${r.state === 'succeeded' ? 'bg-emerald-50 text-emerald-700' : r.state === 'failed' ? 'bg-rose-50 text-rose-700' : 'bg-ink-100 text-ink-600'}`}>{r.state}</span>
              {r.endReason && r.endReason !== r.state && <span className="col-span-2 text-ink-500">{r.endReason}</span>}
            </li>
          ))}
        </ul>
        {view.lease && <p className="mt-1 text-xs text-ink-500">Lease: {view.lease.holderId} ({view.lease.driver}), generation {view.lease.generation}</p>}
      </Section>
      <Section title="Events" actions={<DownloadTimeline ticketKey={job.ticketKey} events={events} />}><Timeline events={events} /></Section>
    </div>,
  };
  const panelArea = (Object.keys(panels) as Array<Exclude<Tab, 'activity'>>).map(k => (
    <div key={k} role="tabpanel" aria-label={tabs.find(t => t.id === k)!.label} hidden={current !== k} className={wide ? 'p-4' : 'py-4'}>{panels[k]}</div>
  ));

  const links: Links | null = view.links ? { ...view.links, branch: job.branch, jobId: id, files: changes?.set.files.filter(f => f.status !== 'deleted').map(f => f.path) ?? [] } : null;
  if (wide) {
    return (
      <LinksContext.Provider value={links}>
      <div className="flex h-[calc(100dvh-3.5rem)]">
        {xl && (
          <JobSidebar jobs={jobs} cards={cards} currentId={job.id} />
        )}
        <ResizablePanelGroup id="job-workspace" orientation="horizontal" className="min-w-0 flex-1" defaultLayout={loadLayout()} onLayoutChanged={saveLayout}>
          <ResizablePanel id="main" minSize="35">
            <main className="flex h-full min-w-0 flex-col">
              <div className="border-b border-ink-200 bg-white px-6 py-4">
                <div className="mx-auto max-w-[800px] space-y-3">
                  <JobHeader view={view} title={title} card={card} connected={connected} editor={editor} onEditor={v => { setEditor(v); saveEditor(v); }} />
                  {outcome}
                  <ActionBar allowed={barActions} gate={job.gate} gateSubject={view.gateSubject} phases={phases} send={send} addTicket={addTicket} summary={summary} replying={job.replying}>{preview}</ActionBar>
                  {attention}
                </div>
              </div>
              <ActivityStream items={activity} messages={messages} checks={checks} questions={job.browserQuestions} phaseLabel={phaseLabel} stoppedBy={stoppedBy} work={work} fixOffer={fixOffer} className="min-h-0 flex-1 px-6" />
              {composer(false)}
            </main>
          </ResizablePanel>
          <ResizableHandle withHandle aria-label="Resize the side panel" className="bg-ink-200 hover:bg-brand data-[separator=active]:bg-brand" />
          <ResizablePanel id="side" defaultSize="36" minSize={360} maxSize="60">
            <Tabs value={current} onValueChange={v => setTab(v as Tab)} className="flex h-full flex-col gap-0 bg-white">
              <SideTabs tabs={sideTabs} />
              <div className="min-h-0 flex-1 overflow-y-auto">
                {(Object.keys(panels) as Array<Exclude<Tab, 'activity'>>).map(k => (
                  <TabsContent key={k} value={k} forceMount className="px-5 py-4 data-[state=inactive]:hidden">{panels[k]}</TabsContent>
                ))}
              </div>
            </Tabs>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
      </LinksContext.Provider>
    );
  }

  // Four sections and More: five labelled tabs do not fit a phone, so Review comments, Ticket, Terminal, Config and Timeline live in the drawer.
  const bottomTabs = tabs.filter(t => ['activity', 'plan', 'changes', 'evidence'].includes(t.id));
  const inDrawer = ['comments', 'terminal', 'config', 'timeline'].includes(current);
  return (
    <LinksContext.Provider value={links}>
    <div className="pb-[calc(8rem+env(safe-area-inset-bottom))]">
      <header className="sticky top-0 z-20 flex h-14 items-center gap-1 border-b border-ink-200 bg-white/95 px-1 backdrop-blur">
        <a href="#/" aria-label="Back to jobs" className="flex size-11 items-center justify-center text-ink-900"><Icon d="M15 6l-6 6 6 6" /></a>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold text-ink-900">{title}</p>
          <p className="flex items-center gap-2 truncate text-xs text-ink-500">
            <TicketKey links={links} ticketKey={job.ticketKey} />{(job.alsoCovers?.length ?? 0) > 0 && <span className="font-mono">+{job.alsoCovers.length}</span>}<Diff diff={card.diff} /><span className={connected ? 'text-emerald-700' : ''}>{connected ? '● live' : '○ reconnecting'}</span>
          </p>
        </div>
        <button aria-label="More" onClick={() => setSheet('more')} className="flex size-11 items-center justify-center text-ink-900"><Icon d="M5 12h.01M12 12h.01M19 12h.01" /></button>
      </header>
      <div className="space-y-2.5 border-b border-ink-200 bg-white px-4 py-3">
        <PhoneProgress job={job} onOpen={() => setSheet('steps')} />
        {outcome}
        {gateOpen && (
          <button onClick={() => setSheet('approve')} className="flex w-full items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-left">
            <span className="size-2 shrink-0 rounded-full bg-amber-500" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-ink-900">{job.gate === 'push_gate' ? 'Ready to push' : 'Plan ready for approval'}</span>
              <span className="block truncate"><ProofLine items={summary} /></span>
            </span>
            <span className="rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-on-brand">Review</span>
          </button>
        )}
        <ActionBar allowed={barActions} gate={job.gate} gateSubject={view.gateSubject} phases={phases} send={send} showGate={false} only={PHONE_MAIN_ACTIONS} />
        {attention}
      </div>
      <div className="px-4">
        <div hidden={current !== 'activity'}>
          <ActivityStream items={activity} messages={messages} checks={checks} questions={job.browserQuestions} phaseLabel={phaseLabel} stoppedBy={stoppedBy} work={work} fixOffer={fixOffer} className="" />
          {current === 'activity' && composer(true)}
        </div>
        {panelArea}
      </div>
      <nav aria-label="Job sections" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-ink-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        {bottomTabs.map(t => (
          <button key={t.id} aria-current={current === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}
            className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${current === t.id ? 'text-brand-text' : 'text-ink-500'}`}>
            <Icon d={t.icon} className="size-[22px]" />{t.label}
            {t.badge && <span className="absolute top-1.5 left-[58%]">{t.badge}</span>}
          </button>
        ))}
        <button aria-current={inDrawer ? 'page' : undefined} onClick={() => setSheet('more')}
          className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${inDrawer ? 'text-brand-text' : 'text-ink-500'}`}>
          <Icon d="M4 6h16M4 12h16M4 18h16" className="size-[22px]" />{inDrawer ? (TAB_LABELS[current] ?? 'More') : 'More'}
          {job.terminal && <span className="absolute top-1.5 left-[58%]"><Dot tone="bg-emerald-500" /></span>}
        </button>
      </nav>
      {sheet === 'approve' && gateOpen && (
        <Sheet title={job.gate === 'push_gate' ? `Push ${job.ticketKey}?` : `Approve the plan for ${job.ticketKey}?`} onClose={() => setSheet(null)}>
          <ApproveSheet gate={job.gate!} subject={view.gateSubject!} items={summary} diff={card.diff}
            onChanges={() => { setTab('changes'); setSheet(null); }}
            onDecide={async decision => { await send({ type: 'decideGate', gate: job.gate!, decision, subject: view.gateSubject!, note: '' }); setSheet(null); }}
            onCancel={() => setSheet(null)} />
        </Sheet>
      )}
      {sheet === 'more' && (
        <Sheet title={job.ticketKey} onClose={() => setSheet(null)}>
          <div className="space-y-5">
            {(PHONE_DRAWER_ACTIONS.some(a => allowedActions.includes(a)) || preview) && (
              <section aria-label="Job actions" className="space-y-2">
                <h3 className="text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">Actions</h3>
                <ActionBar allowed={barActions} gate={job.gate} gateSubject={view.gateSubject} phases={phases} send={async c => { await send(c); setSheet(null); }} showGate={false} only={PHONE_DRAWER_ACTIONS}>{preview}</ActionBar>
              </section>
            )}
            <section aria-label="Sections" className="overflow-hidden rounded-xl border border-ink-200">
              {([...(showComments ? ['comments' as const] : []), 'ticket', 'terminal', 'config', 'timeline'] as const).map(t => (
                <button key={t} onClick={() => { setTab(t); setSheet(null); }} aria-current={current === t ? 'page' : undefined}
                  className={`flex min-h-12 w-full items-center gap-3 border-b border-ink-200 px-4 text-left text-[15px] last:border-b-0 ${current === t ? 'bg-brand-soft text-brand-text' : 'text-ink-900'}`}>
                  {TAB_LABELS[t]}
                  {t === 'terminal' && job.terminal && <span className="ml-auto flex items-center gap-1.5 text-xs text-emerald-700"><Dot tone="bg-emerald-500" />attached</span>}
                </button>
              ))}
              {view.worktree && <a href={editorLink(editor, view.worktree.path)} className="flex min-h-12 items-center border-t border-ink-200 px-4 text-[15px] text-brand-text">Open in {EDITORS[editor].label} (on {view.worktree.runner})</a>}
            </section>
            <section aria-label="Theme" className="space-y-2">
              <h3 className="text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">Theme</h3>
              <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-1 rounded-lg bg-ink-100 p-1">
                {(['system', 'light', 'dark'] as const).map(t => (
                  <button key={t} role="radio" aria-checked={theme === t} onClick={() => setTheme(t)}
                    className={`h-9 rounded-md text-[13px] font-medium capitalize ${theme === t ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-600'}`}>{t}</button>
                ))}
              </div>
            </section>
          </div>
        </Sheet>
      )}
      {sheet === 'steps' && (
        <Sheet title="Phases" onClose={() => setSheet(null)}>
          <PhaseList job={job} />
        </Sheet>
      )}
    </div>
    </LinksContext.Provider>
  );
}

const NO_CARD: JobCard = { title: null, now: null, diff: null };

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function Icon({ d, className = 'size-5' }: { d: string; className?: string }) {
  return <svg viewBox="0 0 24 24" className={`${className} shrink-0`} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
}
function Dot({ tone }: { tone: string }) {
  return <span className={`inline-block size-1.5 rounded-full ${tone}`} />;
}
function Count({ n }: { n: number }) {
  return <span className="rounded bg-ink-100 px-1.5 font-mono text-[11px] text-ink-600">{n}</span>;
}
function Empty({ children }: { children: ReactNode }) {
  return <p className="py-10 text-center text-sm text-ink-500">{children}</p>;
}

/** A bottom sheet for a phone (shadcn/Radix dialog): focus stays inside, Escape and the scrim close it. */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <ShSheet open onOpenChange={o => { if (!o) onClose(); }}>
      <SheetContent side="bottom" className="max-h-[85dvh] gap-0 overflow-y-auto rounded-t-2xl border-ink-200 px-5 pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <span aria-hidden className="mx-auto mb-3 block h-1.5 w-9 rounded-full bg-ink-300" />
        <SheetHeader className="p-0 pb-2 text-left">
          <SheetTitle className="text-lg font-semibold text-ink-900">{title}</SheetTitle>
          <SheetDescription className="sr-only">{title}</SheetDescription>
        </SheetHeader>
        {children}
      </SheetContent>
    </ShSheet>
  );
}

const LAYOUT_KEY = 'runner-next.job-layout';
function loadLayout(): Record<string, number> | undefined {
  try { const v = localStorage.getItem(LAYOUT_KEY); return v ? JSON.parse(v) as Record<string, number> : undefined; } catch { return undefined; }
}
function saveLayout(layout: Record<string, number>): void {
  try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* storage blocked: the width lasts this visit */ }
}

/** The side panel's tabs (shadcn/Radix: arrow keys move between them), fading at an edge when more are hidden. */
const compactInput = cn(inputClass, 'mt-1 h-8 py-1 text-[13px]');

function SideTabs({ tabs }: { tabs: Array<{ id: Tab; label: string; badge?: ReactNode }> }) {
  const fade = useScrollFade<HTMLDivElement>();
  return (
    <TabsList ref={fade} variant="line" aria-label="Job sections"
      className="fade-x h-auto w-full shrink-0 justify-start gap-4 group-data-[orientation=horizontal]/tabs:h-auto overflow-x-auto rounded-none border-b border-ink-200 bg-transparent p-0 px-5 [scrollbar-width:none]">
      {tabs.map(t => (
        <TabsTrigger key={t.id} value={t.id}
          className="h-auto flex-none gap-1.5 rounded-none border-0 bg-transparent px-0 py-3 text-[13px] font-medium text-ink-500 shadow-none rounded-sm hover:text-ink-900 focus-visible:border-0 focus-visible:ring-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand data-[state=active]:bg-transparent data-[state=active]:text-ink-900 group-data-[orientation=horizontal]/tabs:after:bottom-0 after:bg-ink-900 dark:data-[state=active]:bg-transparent">
          {t.label}{t.badge}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

/** What was proven, a note, and the decision: the phone's push or plan approval. */
function ApproveSheet({ gate, subject, items, diff, onChanges, onDecide, onCancel }: {
  gate: string; subject: string; items: ProofItem[]; diff: JobCard['diff'];
  onChanges: () => void; onDecide: (d: 'approve' | 'reject') => Promise<void>; onCancel: () => void;
}) {
  const [confirmReject, setConfirmReject] = useState(false);
  return (
    <div className="space-y-1">
      <p className="mb-2 font-mono text-xs text-ink-500">{subject}</p>
      <ul>
        {items.map(p => (
          <li key={p.text} className="flex items-start gap-2.5 border-b border-ink-200 py-2.5 text-sm text-ink-900">
            <span className={p.ok === false ? 'text-rose-700' : p.ok ? 'text-emerald-700' : 'text-ink-500'}>
              <Icon d={p.ok === false ? 'M6 6l12 12M18 6L6 18' : p.ok ? 'M5 12l5 5 9-10' : 'M12 8v4m0 4h.01'} className="size-[18px]" />
            </span>{p.text}
          </li>
        ))}
        {diff && (
          <li className="flex items-center gap-2.5 py-2.5 text-sm text-ink-900">
            <Icon d="M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9" className="size-[18px] text-ink-500" />
            {diff.files} file{diff.files === 1 ? '' : 's'} · <Diff diff={diff} />
            <button onClick={onChanges} className="ml-auto text-brand-text">See changes</button>
          </li>
        )}
      </ul>
      <p className="pt-2 text-[13px] text-ink-500">{gate === 'push_gate' ? 'Want changes? Use Send back to fix in the chat.' : 'Want changes? Tell the agent in the chat; it revises the plan and you approve the new revision.'}</p>
      <div className="flex flex-col gap-2 pt-3">
        <button onClick={() => onDecide('approve')} className="h-12 rounded-xl bg-brand text-base font-semibold text-on-brand">{gate === 'push_gate' ? 'Approve push' : 'Approve plan'}</button>
        {!confirmReject ? (
          <button onClick={() => setConfirmReject(true)} className="h-11 text-[15px] text-rose-700">Reject and stop the job</button>
        ) : (
          <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-3">
            <p className="text-sm text-ink-800">This stops the job; its work is not pushed.</p>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => onDecide('reject')} className="h-11 rounded-lg bg-rose-600 text-[15px] font-semibold text-white">Yes, reject</button>
              <button onClick={() => setConfirmReject(false)} className="h-11 rounded-lg border border-ink-300 bg-white text-[15px] text-ink-800">Keep the job</button>
            </div>
          </div>
        )}
        <button onClick={onCancel} className="h-11 text-[15px] text-ink-500">Cancel</button>
      </div>
    </div>
  );
}

/** The template's phases as dots on a hairline; the current one is filled in its status colour. */
const PHONE_MAIN_ACTIONS: ActionName[] = ['pause', 'resume', 'retry', 'detach'];
const PHONE_DRAWER_ACTIONS: ActionName[] = ['attach', 'rewind', 'cancel'];
const TAB_LABELS: Partial<Record<Tab, string>> = { comments: 'Review comments', ticket: 'Ticket', terminal: 'Terminal', config: 'Config', timeline: 'Timeline' };

const TONE_DOT = { stopped: 'bg-rose-500 ring-rose-100', waiting: 'bg-amber-500 ring-amber-100', working: 'bg-blue-500 ring-blue-50' } as const;

/** A phase's mark: a green tick when done, the ring when current, a red ring when its last run failed, grey to do. */
export function PhaseDot({ state, tone, size = 'sm' }: { state: PhaseState; tone: keyof typeof TONE_DOT; size?: 'sm' | 'lg' }) {
  const box = size === 'lg' ? 'size-4' : 'size-3.5';
  if (state === 'done') {
    return (
      <span aria-hidden className={`flex ${box} shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white`}>
        <svg viewBox="0 0 12 12" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 6.2 5 8.5l4.5-5" /></svg>
      </span>
    );
  }
  if (state === 'current') return <span aria-hidden className={`size-2.5 shrink-0 rounded-full ring-[3px] ${TONE_DOT[tone]}`} />;
  if (state === 'failed') return <span aria-hidden className={`${box} shrink-0 rounded-full border-2 border-rose-500 bg-rose-50`} />;
  return <span aria-hidden className="size-2.5 shrink-0 rounded-full border-[1.5px] border-ink-300" />;
}

const STATE_WORD: Record<PhaseState, string> = { done: 'done', current: 'now', failed: 'failed last time', todo: 'to do' };

/** A phone's stepper: one line and a thin bar instead of a row that scrolls sideways; a tap shows every phase. */
function PhoneProgress({ job, onOpen }: { job: JobState; onOpen: () => void }) {
  const { at, finished, tone, steps } = phaseStates(job);
  const n = finished ? steps.length : at + 1;
  const label = finished ? 'Done' : TITLES[steps[at]?.id ?? ''] ?? steps[at]?.id ?? 'Queued';
  return (
    <button onClick={onOpen} aria-label={`Phases: ${label}, step ${n} of ${steps.length}`} className="block w-full space-y-1.5 text-left">
      <span className="flex items-center gap-2 text-[13px]">
        {finished ? <PhaseDot state="done" tone={tone} /> : <PhaseDot state="current" tone={tone} />}
        <span className="font-medium text-ink-900">{label}</span>
        <span className="text-xs text-ink-500">Step {Math.max(n, 0)} of {steps.length}</span>
        <Chevron className="ml-auto size-4 -rotate-90 text-ink-400" />
      </span>
      <span className="block h-1 overflow-hidden rounded-full bg-ink-200">
        <span className="block h-full rounded-full bg-emerald-600" style={{ width: `${(Math.max(n, 0) / steps.length) * 100}%` }} />
      </span>
    </button>
  );
}

export function PhaseList({ job }: { job: JobState }) {
  const { tone, steps } = phaseStates(job);
  return (
    <ol className="space-y-0.5">
      {steps.map(s => (
        <li key={s.id} aria-current={s.state === 'current' ? 'step' : undefined} className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-[15px] ${s.state === 'current' ? 'bg-ink-100 font-medium text-ink-900' : s.state === 'done' ? 'text-ink-800' : s.state === 'failed' ? 'text-rose-700' : 'text-ink-500'}`}>
          <PhaseDot state={s.state} tone={tone} size="lg" />
          {TITLES[s.id] ?? s.id}
          <span className="ml-auto text-xs text-ink-500">{s.state === 'done' ? 'Done' : s.state === 'current' ? 'Now' : s.state === 'failed' ? 'Failed last time' : ''}</span>
        </li>
      ))}
    </ol>
  );
}

export function PhaseStepper({ job }: { job: JobState }) {
  const { at, tone, steps } = phaseStates(job);
  const list = useRef<HTMLOListElement>(null);
  const fade = useScrollFade<HTMLOListElement>();
  useEffect(() => {
    const box = list.current;
    const el = box?.querySelector<HTMLElement>('[aria-current="step"]');
    if (box && el && box.scrollWidth > box.clientWidth) box.scrollLeft = el.offsetLeft - 48;
  }, [at]);
  return (
    <ol ref={el => { list.current = el; fade(el); }} className="fade-x relative flex items-center overflow-x-auto text-xs [scrollbar-width:none]" aria-label="Phases">
      {steps.map((s, i) => {
        const lit = s.state === 'done' || s.state === 'current';
        return (
          <li key={s.id} className="flex shrink-0 items-center" aria-current={s.state === 'current' ? 'step' : undefined} aria-label={`${TITLES[s.id] ?? s.id}: ${STATE_WORD[s.state]}`}>
            {i > 0 && <span aria-hidden className={`mx-1.5 h-0.5 w-4 rounded-full ${lit ? 'bg-emerald-600' : 'bg-ink-200'}`} />}
            <span className={`flex items-center gap-1.5 ${s.state === 'current' ? 'font-medium text-ink-900' : s.state === 'done' ? 'text-ink-800' : s.state === 'failed' ? 'text-rose-700' : 'text-ink-500'}`}>
              <PhaseDot state={s.state} tone={tone} />
              {TITLES[s.id] ?? s.id}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** The ticket key, a link to the ticket when Jira is connected. */
function TicketKey({ links, ticketKey }: { links: Links | null; ticketKey: string }) {
  const href = links && ticketHref(links, ticketKey);
  return href ? <a href={href} target="_blank" rel="noreferrer" className="font-mono text-brand-text hover:underline">{ticketKey} ↗</a> : <span className="font-mono">{ticketKey}</span>;
}

function Branch({ links, branch }: { links: Links | null; branch: string }) {
  const href = links && branchHref(links);
  return href ? <a href={href} target="_blank" rel="noreferrer" className="max-w-full truncate font-mono text-brand-text hover:underline">{branch} ↗</a> : <span className="max-w-full truncate font-mono">{branch}</span>;
}

function JobHeader({ view, title, card, connected, editor, onEditor }: { view: JobView; title: string; card: JobCard; connected: boolean; editor: Editor; onEditor: (e: Editor) => void }) {
  const { job } = view;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="min-w-0 truncate text-base font-semibold text-ink-900">{title}</h1>
        <StatusBadge status={job.status} />
        {job.config.autoApprovePlan && job.config.autoPush && <span className="rounded-full border border-ink-300 bg-ink-100 px-2 text-xs font-medium leading-5 text-ink-600">autopilot</span>}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-500">
        <span className={`flex items-center gap-1.5 ${connected ? 'text-emerald-700' : 'text-ink-500'}`}><span className={`size-1.5 rounded-full ${connected ? 'bg-emerald-500' : 'bg-ink-400'}`} />{connected ? 'Live' : 'Reconnecting'}</span>
        <TicketKey links={view.links ? { ...view.links, branch: job.branch } : null} ticketKey={job.ticketKey} />
        {(job.alsoCovers ?? []).map(k => <TicketKey key={k} links={view.links ? { ...view.links, branch: job.branch } : null} ticketKey={k} />)}
        {job.branch && <Branch links={view.links ? { ...view.links, branch: job.branch } : null} branch={job.branch} />}
        {card.diff && <span>{card.diff.files} file{card.diff.files === 1 ? '' : 's'} <Diff diff={card.diff} /></span>}
        {job.prUrl && <a className="text-brand-text hover:underline" href={job.prUrl}>Pull request ↗</a>}
        {view.worktree && <EditorButton worktree={view.worktree} editor={editor} onEditor={onEditor} />}
        {view.worktreeRemovedAt && <span title="The job's plan, changes, evidence and timeline are kept; the branch stays in the repository">Worktree removed {new Date(view.worktreeRemovedAt).toLocaleDateString()}</span>}
      </div>
      <PhaseStepper job={job} />
    </div>
  );
}

/** Opens the job's working copy in the operator's editor; the menu picks the editor or copies the path. */
function EditorButton({ worktree, editor, onEditor }: { worktree: { runner: string; path: string }; editor: Editor; onEditor: (e: Editor) => void }) {
  return (
    <span className="ml-auto inline-flex h-7 items-stretch overflow-hidden rounded-md border border-ink-300 bg-white text-xs font-medium text-ink-900">
      <a className="flex items-center gap-1.5 px-2.5 hover:bg-ink-50" href={editorLink(editor, worktree.path)} title={`The job's working copy on ${worktree.runner}: ${worktree.path}`}>
        <Icon d="M14 3h7v7M10 14 21 3M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5" className="size-3.5" />Open in {EDITORS[editor].label}
      </a>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="Editor options" className="flex items-center border-l border-ink-300 px-1.5 outline-none hover:bg-ink-50 focus-visible:bg-ink-100 data-[state=open]:bg-ink-100">
          <Chevron className="size-3.5 text-ink-500" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">Open with</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={editor} onValueChange={v => onEditor(v as Editor)}>
            {(Object.entries(EDITORS) as Array<[Editor, { label: string }]>).map(([k, v]) => <DropdownMenuRadioItem key={k} value={k}>{v.label}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void navigator.clipboard?.writeText(worktree.path)}>Copy the worktree path</DropdownMenuItem>
          <p className="truncate px-2 pb-1.5 font-mono text-[11px] text-ink-500" title={worktree.path}>{worktree.runner}: {worktree.path}</p>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

/** The runner's latest report of which planned attachments it downloaded. */
function downloads(events: StoredEvent[]): Downloads | null {
  const last = [...events].reverse().find(e => e.event.type === 'attachments.downloaded')?.event as Extract<StoredEvent['event'], { type: 'attachments.downloaded' }> | undefined;
  return last ? { downloaded: last.downloaded, failed: last.failed, ...(last.noText ? { noText: last.noText } : {}) } : null;
}

function AnswerBox({ question, options, onAnswer }: { question: string; options: string[]; onAnswer: (a: string) => Promise<void> }) {
  return (
    <section aria-label="The agent asks" className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
      <p className="text-[13px] font-semibold text-ink-900">The agent asks</p>
      <QuestionPicker questions={[{ question, options }]} submitLabel="Answer" onSubmit={async ([a]) => { await onAnswer(a!); }} />
    </section>
  );
}

function ConfigSummary({ config, revision, environment, baseBranch }: { config: JobConfig; revision: number; environment: string | null; baseBranch: string | null }) {
  const rows: Array<[string, string]> = [
    ['Environment', environment ?? 'none set up'], ['Start branch', baseBranch ?? 'the repo default'], ['Skill template', config.skillTemplate ?? 'the repo\'s'],
    ['Agent', `${config.provider} · ${config.model}`], ['Skills', config.skills.join(', ') || 'none'],
    ['Autopilot', config.autoApprovePlan && config.autoPush ? 'on' : 'off'], ['Subagents', config.subagents ? 'on' : 'off'],
  ];
  return (
    <Section title={`Config · revision ${revision}`}>
      <dl className="grid grid-cols-[7rem_1fr] gap-y-1 text-sm">{rows.flatMap(([k, v]) => [<dt key={k} className="text-ink-500">{k}</dt>, <dd key={`${k}v`} className="text-ink-800">{v}</dd>])}</dl>
      <p className="mt-2 text-xs text-ink-500">The job cannot be reconfigured in its current state.</p>
    </Section>
  );
}

const parseSkills = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean);

function ConfigPanel({ config, agentPhases, currentPhase, revision, agents, liveProvider, environments, environment, baseBranch, onSave }: {
  config: JobConfig; agentPhases: string[]; currentPhase: string | null; revision: number;
  environments: string[]; environment: string | null; baseBranch: string | null;
  agents: AgentModels[]; liveProvider?: ProviderName;
  onSave: (config: Partial<JobConfig>) => Promise<void>;
}) {
  const autopilot = config.autoApprovePlan && config.autoPush;
  const decode = (c: JobConfig) => Object.fromEntries(agentPhases.map(p => [p, parseEntry(c.provider, c.phaseModels[p])]));
  const [auto, setAuto] = useState(autopilot);
  const [agent, setAgent] = useState<PhaseAgent>({ provider: config.provider, model: config.model });
  const [sk, setSk] = useState(config.skills.join(', '));
  const [pm, setPm] = useState<Record<string, PhaseAgent | null>>(() => decode(config));
  const [sub, setSub] = useState(config.subagents);
  const [env, setEnv] = useState(environment);
  useEffect(() => {
    setSub(config.subagents); setEnv(environment);
    setAuto(autopilot); setAgent({ provider: config.provider, model: config.model }); setSk(config.skills.join(', ')); setPm(decode(config));
  }, [config, autopilot, environment]);
  const phaseModels = Object.fromEntries(Object.entries(pm).flatMap(([p, c]) => { const e = phaseEntry(agent.provider, c); return e ? [[p, e]] : []; }));
  const label = 'block text-xs font-medium text-ink-600';
  return (
    <Section title={`Config · revision ${revision}`}>
      <form className="space-y-4" onSubmit={async e => {
        e.preventDefault();
        await onSave({ provider: agent.provider, model: agent.model, skills: parseSkills(sk), autoApprovePlan: auto, autoPush: auto, phaseModels, subagents: sub, ...(env && env !== environment ? { environment: env } : {}) });
      }}>
        <div className="@container">
          <div className="grid gap-3 @sm:grid-cols-2">
            <div className={`${label} @sm:col-span-2`}>
              <span className="mb-1 block">Agent and model for the job</span>
              <ModelPicker label="Agent and model for the job" agents={agents} value={agent} onChange={c => { if (c) setAgent(c); }} className="w-full" />
            </div>
            {environments.length > 0 && (
              <label className={label}>Environment
                <select className={compactInput} value={env ?? ''} onChange={e => setEnv(e.target.value)}>
                  {environments.map(n => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
            )}
            <div className={label}><span className="mb-1 block">Start branch</span><p className="font-mono text-[13px] font-normal text-ink-800">{baseBranch ?? 'the repo default'}</p></div>
            <label className={`${label} @sm:col-span-2`}>Skills (name adds, -name removes)<input className={compactInput} value={sk} onChange={e => setSk(e.target.value)} placeholder="frontend-quality, -verify-before-reporting" /></label>
          </div>
        </div>
        <div className="@container">
          <p className="mb-1.5 text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">Agent and model per phase</p>
          <div className="grid gap-2 @md:grid-cols-2">
            {agentPhases.map(p => (
              <div key={p} className="min-w-0 text-xs text-ink-500">
                <span className="mb-1 block capitalize">{p}{p === currentPhase && <span className="ml-1.5 text-brand-text normal-case">running</span>}</span>
                <ModelPicker label={`Agent and model for ${p}`} agents={agents} value={pm[p] ?? null} sameAs={agent}
                  liveProvider={p === currentPhase ? liveProvider : undefined} className="w-full"
                  onChange={c => setPm(x => ({ ...x, [p]: c }))} />
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-3 rounded-lg border border-ink-200 p-3">
          <Switch checked={auto} onChange={setAuto} label="Autopilot" hint="Approve a ready plan and a passing review without you." />
          <Switch checked={sub} onChange={setSub} label="Subagents" hint={agent.provider === 'codex' ? CODEX_NO_SUBAGENTS : 'The agent may start helpers; they keep the same sandbox and tool rules.'} />
        </div>
        <div className="flex justify-end"><Button type="submit" tone="primary">Apply</Button></div>
      </form>
      <p className="mt-3 text-xs text-ink-500">
        Autopilot approves a ready plan and a passing review for you.
        {currentPhase && agentPhases.includes(currentPhase) ? ` A new model of the same agent for ${currentPhase} applies to the running session at its next turn; another agent takes over from the next phase run, with a hand-off. ` : ' '}
        Skills apply from the next agent session; an unknown skill name stops the job at preflight.
      </p>
    </Section>
  );
}
