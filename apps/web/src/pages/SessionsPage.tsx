import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { agentName, cliFor, MESSAGE_ATTACHMENT_LIMITS, reduceSession, type SessionEvent, type SessionPlace, type SessionState } from '@runner-next/core';
import { api, ownUploadObjectUrl, sessionFileUrl, uploadSessionFile, type PastSession, type Repo, type SessionFileInfo, type SessionJob, type SessionSetup, type SessionUserCommand } from '../lib/api';
import { agentLabel, ModelPicker, describeAgent } from '../components/ModelPicker';
import { SkillsPicker, skillItems, skillsSummary, type SkillItem } from '../components/SkillsPicker';
import { go, replace, sessionPath } from '../lib/router';
import { LinksContext, type Links } from '../lib/links';
import { streamSession } from '../lib/sse';
import { useModels } from '../lib/models';
import { foldSteps, sessionTranscript, stepFailed, stepLabel, stepsSummary, stepText, type StepLine, type SessionLine } from '../lib/session-transcript';
import { Markdown } from '../components/Markdown';
import { AttachButton, AttachmentChips, useAttachments } from '../components/Attachments';
import { MessageFiles } from '../components/Activity';
import { Button, ErrorText, inputClass } from '../components/ui';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '../components/shadcn/dropdown-menu';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/shadcn/dialog';

const STATUS: Record<SessionState['status'], { label: string; dot: string }> = {
  idle: { label: 'Idle', dot: 'bg-ink-300' },
  waiting: { label: 'Waiting for the runner', dot: 'bg-amber-500' },
  working: { label: 'Working', dot: 'bg-brand' },
  stopping: { label: 'Stopping', dot: 'bg-amber-500' },
};

const agentCount = (n: number) => `${n} agent${n === 1 ? '' : 's'} running`;

function statusLabel(s: SessionState): string {
  const base = s.lastError && s.status === 'idle' ? 'Stopped on an error' : STATUS[s.status].label;
  return s.agentsRunning > 0 ? `${base} · ${agentCount(s.agentsRunning)}` : base;
}

const STARTERS = ['Pick up a Jira ticket and fix it', 'Check a page in Chrome', 'Open a pull request for my branch', 'Explain a project'];

function whereLabel(place: SessionPlace, repos: Repo[]): string {
  if (place.kind === 'none') return 'No folder';
  if (place.kind === 'repo') return repos.find(r => r.id === place.repoId)?.name ?? place.repoId;
  return place.path.split(/[\\/]/).filter(Boolean).at(-1) ?? place.path;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Sessions (plan 66): a plain chat with an agent, with your own setup, in a folder of its own, a project or any folder. */
export function SessionsPage({ id, file }: { id: string | null; file?: string }) {
  const [sessions, setSessions] = useState<SessionState[] | null>(null);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<SessionSetup | null>(null);
  const [menu, setMenu] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [deleting, setDeleting] = useState<SessionState | null>(null);

  const reload = () => api.sessions().then(setSessions, e => setError(message(e)));
  useEffect(() => {
    void reload();
    api.repos().then(setRepos, () => {});
    api.sessionSetup().then(setSetup, () => {});
    // A session made elsewhere, as by an agent, appears by itself.
    const t = setInterval(() => { if (!document.hidden) api.sessions().then(setSessions, () => {}); }, 10_000);
    return () => clearInterval(t);
  }, []);

  const create = async (body?: Parameters<typeof api.newSession>[0]) => {
    setMenu(false);
    try {
      const s = await api.newSession(body);
      setSessions(list => [s, ...(list ?? [])]);
      go(sessionPath(s.id));
    } catch (e) {
      setError(message(e));
    }
  };

  const remove = async (s: SessionState) => {
    setDeleting(null);
    try {
      await api.deleteSession(s.id);
      setSessions(list => list?.filter(x => x.id !== s.id) ?? list);
      if (s.id === id) go('/sessions');
    } catch (e) {
      setError(message(e));
    }
  };

  const changed = (s: SessionState) => setSessions(list => {
    if (!list) return list;
    if (s.archived) return list.filter(x => x.id !== s.id);
    return list.some(x => x.id === s.id) ? list.map(x => (x.id === s.id ? s : x)) : [s, ...list];
  });

  return (
    <div className="flex h-[calc(100dvh-7.5rem)] md:h-[calc(100dvh-3.5rem)]">
      <aside className={`w-full shrink-0 flex-col border-r border-ink-200 p-2 md:flex md:w-64 ${id ? 'hidden' : 'flex'}`}>
        <div className="relative mb-2 flex gap-1">
          <Button tone="primary" className="flex-1" onClick={() => void create()}>+ New session</Button>
          <Button tone="primary" aria-label="More ways to start" aria-expanded={menu} className="px-2" onClick={() => setMenu(v => !v)}>▾</Button>
          {menu && (
            <div className="absolute top-full right-0 left-0 z-10 mt-1 rounded-lg border border-ink-200 bg-white p-1 shadow-lg">
              <button type="button" onClick={() => void create()} className="block w-full rounded px-2 py-1.5 text-left hover:bg-ink-50">
                <span className="block text-[13px] font-medium">New session</span><span className="block text-[11.5px] text-ink-500">A plain session</span>
              </button>
              <button type="button" onClick={() => { setMenu(false); setContinuing(true); }} className="block w-full rounded px-2 py-1.5 text-left hover:bg-ink-50">
                <span className="block text-[13px] font-medium">Continue an earlier session…</span><span className="block text-[11.5px] text-ink-500">One of your Claude Code or Codex sessions on the runner's computer</span>
              </button>
            </div>
          )}
        </div>
        {continuing && setup && <ContinueDialog runners={setup.runners} onClose={() => setContinuing(false)}
          onPick={(runnerId, row) => { setContinuing(false); void create({ continue: { runnerId, provider: row.provider, agentSessionId: row.id, path: row.cwd!, title: row.title } }); }} />}
        <ErrorText error={error} />
        <nav aria-label="Sessions" className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {sessions?.length === 0 && <p className="px-2 py-3 text-[13px] text-ink-500">No sessions yet. A session is Claude, Codex or another model as you use it yourself, with your connectors and pull requests.</p>}
          {sessions?.map(s => (
            <div key={s.id} className="group relative">
            <a href={`#${sessionPath(s.id)}`} aria-current={s.id === id ? 'page' : undefined}
              className={`block rounded-md border py-2 pr-8 pl-2.5 ${s.id === id ? 'border-ink-200 bg-ink-50' : 'border-transparent hover:bg-ink-50'}`}>
              <span className="block truncate text-[13px] font-medium text-ink-900">{s.title}</span>
              <span className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-ink-500">
                <span className={`size-1.5 rounded-full ${s.agentsRunning > 0 && s.status === 'idle' ? 'animate-pulse bg-brand' : STATUS[s.status].dot}`} aria-hidden />
                <span className="shrink-0">{statusLabel(s)}</span>
                <span aria-hidden>·</span>
                <span className="truncate font-mono">{whereLabel(s.place, repos)}</span>
              </span>
            </a>
            <button type="button" aria-label={`Delete ${s.title}`} title="Delete" onClick={() => setDeleting(s)}
              className="absolute top-2 right-1.5 rounded p-1 text-ink-500 opacity-0 group-hover:opacity-100 hover:bg-ink-100 hover:text-rose-600 focus-visible:opacity-100"><TrashIcon /></button>
            </div>
          ))}
        </nav>
      </aside>
      {id
        ? <SessionChat key={id} id={id} file={file} repos={repos} onChanged={changed} setup={setup} onDelete={setDeleting}
            onDefaults={skillsOff => api.setSessionDefaults(skillsOff).then(d => setSetup(x => (x ? { ...x, defaults: d } : x)), e => setError(message(e)))} />
        : <div className="hidden flex-1 items-center justify-center text-sm text-ink-500 md:flex">Open a session, or start a new one.</div>}
      {deleting && (
        <Dialog open onOpenChange={o => { if (!o) setDeleting(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Delete this session?</DialogTitle>
              <DialogDescription>
                “{deleting.title}” leaves Runner Next for good, with its chat and the files it sent. The jobs it made stay, and so do the agent's own conversation on the runner's computer and any files it changed in a folder.
              </DialogDescription>
            </DialogHeader>
            {(deleting.status === 'working' || deleting.status === 'stopping') && <p className="text-[13px] text-rose-700">It is working: stop it first.</p>}
            <div className="flex justify-end gap-2">
              <Button tone="ghost" onClick={() => setDeleting(null)}>Cancel</Button>
              <Button tone="danger" onClick={() => void remove(deleting)}>Delete</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function SessionChat({ id, file, repos, onChanged, setup, onDefaults, onDelete }: {
  id: string; file?: string; repos: Repo[]; onChanged: (s: SessionState) => void; setup: SessionSetup | null; onDefaults: (skillsOff: string[]) => Promise<unknown>;
  onDelete: (s: SessionState) => void;
}) {
  const [events, setEvents] = useState<SessionEvent[] | null>(null);
  const [links, setLinks] = useState<Links | null>(null);
  const [jobs, setJobs] = useState<SessionJob[]>([]);
  const [error, setError] = useState<string | null>(null);
  const session = useMemo(() => (events?.length ? reduceSession(events) : null), [events]);
  const lines = useMemo(() => sessionTranscript(events ?? []), [events]);
  const items = useMemo(() => foldSteps(lines), [lines]);
  const models = useModels();
  const who = session ? agentLabel(models, session.provider) : '';
  const log = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  const att = useAttachments({
    limit: MESSAGE_ATTACHMENT_LIMITS.perMessage, tooMany: `at most ${MESSAGE_ATTACHMENT_LIMITS.perMessage} files can go with one message`,
    upload: file => uploadSessionFile(id, file).then(u => u.id),
  });

  useEffect(() => {
    let live = true;
    let stop = () => {};
    api.session(id).then(r => {
      if (!live) return;
      setEvents(r.events);
      setLinks(r.links);
      setJobs(r.jobs);
      stop = streamSession(id, r.events.at(-1)?.seq ?? 0, e => setEvents(list => (list && !list.some(x => x.seq === e.seq) ? [...list, e] : list)));
    }, e => setError(message(e)));
    return () => { live = false; stop(); };
  }, [id]);

  useEffect(() => { if (session) onChanged(session); }, [session?.status, session?.title, session?.place, session?.lastError, session?.agentsRunning]);

  // The runner sends a session's files as a turn ends.
  const [files, setFiles] = useState<SessionFileInfo[]>([]);
  const ended = events?.filter(e => e.type === 'turn.ended').length ?? 0;
  useEffect(() => { api.sessionFiles(id).then(setFiles, () => {}); }, [id, ended]);
  // The jobs the agent made: their state as of the turn's end. Each card goes where it was made.
  const activity = events?.filter(e => e.type === 'turn.activity').length ?? 0;
  useEffect(() => { if (activity) api.session(id).then(r => setJobs(r.jobs), () => {}); }, [id, ended, activity]);
  const jobAt = useMemo(() => {
    const at = new Map<string, SessionJob>();
    let n = 0;
    for (const l of lines) if (l.kind === 'tool' && l.tool === JOB_CREATE && l.ok && jobs[n]) at.set(l.key, jobs[n++]!);
    return at;
  }, [lines, jobs]);

  // A file opens from Files or from its name in the chat, which puts it in the address.
  const [open, setOpen] = useState<string | null>(file ?? null);
  useEffect(() => { if (file) setOpen(file); }, [file]);
  const close = () => { setOpen(null); if (file) replace(sessionPath(id)); };
  const chatLinks = useMemo<Links | null>(() => (links ? { ...links, branch: null, sessionId: id, files: files.map(f => f.path) } : null), [links, id, files]);
  // Only the chat scrolls: scrolling an element into view would move the whole page as well.
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [lines]);

  // The answer carries the new state; the stream brings the events, and a refetch covers a missed one.
  const run = async (c: SessionUserCommand) => {
    setError(null);
    try {
      await api.sessionCommand(id, c);
      const r = await api.session(id);
      setEvents(r.events);
      setJobs(r.jobs);
    } catch (e) {
      setError(message(e));
    }
  };

  if (!session) return <div className="flex-1 p-6 text-sm text-ink-500">{error ?? 'Loading…'}</div>;
  const busy = session.status === 'working' || session.status === 'stopping';
  const canSend = (draft.trim() !== '' || att.files.length > 0) && sending === null;
  const send = async () => {
    if (!canSend) return;
    const text = draft.trim();
    att.setProblem(null);
    try {
      const ids = await att.uploadAll(setSending);
      if (!ids) return;
      setDraft('');
      att.clear();
      await run(ids.length ? { type: 'send', text, files: ids } : { type: 'send', text });
    } finally {
      setSending(null);
    }
  };
  const drop = att.dropTarget(true);

  return (
    <section aria-label="Chat" className="flex min-w-0 flex-1 flex-col">
      <SessionHeader session={session} onRun={run} files={files} onOpen={setOpen} onDelete={() => onDelete(session)} />
      {open && <FileView sessionId={id} path={open} onClose={close} />}
      <SettingsLine session={session} repos={repos} onRun={run} setup={setup} onDefaults={onDefaults} />
      <div ref={log} className="min-h-0 flex-1 overflow-y-auto">
        {lines.length === 0
          ? <EmptyChat agent={session.provider} name={who} onPick={setDraft} />
          : <LinksContext.Provider value={chatLinks}><div className="mx-auto max-w-[800px] space-y-3 px-6 py-4">{items.map((l, i) => {
            if (l.kind === 'steps') return <Steps key={l.key} lines={l.lines} live={busy && i === items.length - 1} />;
            const job = jobAt.get(l.key);
            return job ? <JobCard key={l.key} job={job} /> : <Line key={l.key} line={l} agent={who} />;
          })}</div></LinksContext.Provider>}
      </div>
      <div className="mx-auto w-full max-w-[800px] px-4 pb-4">
        <ErrorText error={error} />
        <div {...drop} className={`overflow-hidden rounded-xl border bg-white ${att.dragging ? 'border-brand' : 'border-ink-200'}`}>
          <StatusStrip session={session} agent={who} onStop={() => void run({ type: 'stop' })} />
          {att.files.length > 0 && <div className="px-3 pt-2.5"><AttachmentChips files={att.files} disabled={sending !== null} onRemove={att.remove} /></div>}
          <textarea aria-label="Message" rows={2} value={draft} onChange={e => setDraft(e.target.value)} placeholder={`Message ${who}…`} onPaste={att.onPaste}
            onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
            className="block w-full resize-none bg-transparent px-3 py-2.5 text-[14px] outline-none" />
          {(att.problem || sending) && (
            <div className="px-3 pb-1 text-xs">
              {sending && <p role="status" className="text-ink-500">{sending}</p>}
              {att.problem && <p role="alert" className="text-rose-700">{att.problem}</p>}
            </div>
          )}
          <div className="flex items-center justify-end gap-2 px-2 pb-2">
            <AttachButton onPick={att.add} disabled={sending !== null} />
            <span className="mr-auto pl-1 text-[11.5px] text-ink-500">{busy ? 'A message sent now goes in the next turn.' : '⏎ send · ⇧⏎ new line · paste or drop files'}</span>
            <Button tone="primary" disabled={!canSend} onClick={() => void send()}>Send</Button>
          </div>
        </div>
      </div>
    </section>
  );
}

function TrashIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 4h11M6.5 4V2.5h3V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5" />
    </svg>
  );
}

function SessionHeader({ session, onRun, files, onOpen, onDelete }: {
  session: SessionState; onRun: (c: SessionUserCommand) => Promise<void>; files: SessionFileInfo[]; onOpen: (path: string) => void; onDelete: () => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [listing, setListing] = useState(false);
  return (
    <>
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-ink-200 px-4">
      <a href="#/sessions" className="text-ink-500 md:hidden" aria-label="All sessions">‹</a>
      {renaming === null
        ? <h1 className="min-w-0 truncate text-[14px] font-semibold">{session.title}</h1>
        : <form className="flex min-w-0 flex-1 gap-2" onSubmit={e => { e.preventDefault(); void onRun({ type: 'rename', title: renaming }).then(() => setRenaming(null)); }}>
            <input aria-label="Title" autoFocus value={renaming} onChange={e => setRenaming(e.target.value)} className={`${inputClass} h-8 flex-1`} />
            <Button type="submit">Save</Button>
            <Button type="button" tone="ghost" onClick={() => setRenaming(null)}>Cancel</Button>
          </form>}
      {files.length > 0 && <Button tone="ghost" aria-expanded={listing} className="ml-auto h-7 text-[12px]" onClick={() => setListing(v => !v)}>Files ({files.length})</Button>}
      <span className={`${files.length > 0 ? '' : 'ml-auto '}shrink-0 text-[11.5px] text-ink-500`}>{session.turns > 0 && `${session.provider === 'claude' ? `$${session.usd.toFixed(2)} · ` : ''}${session.turns} turn${session.turns === 1 ? '' : 's'}`}</span>
      <Button tone="ghost" aria-label="Delete session" title="Delete session" className="px-2 text-ink-500 hover:text-rose-600" onClick={onDelete}><TrashIcon /></Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button tone="ghost" aria-label="More actions">⋯</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setRenaming(session.title)}>Rename</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void onRun({ type: 'archive' }).then(() => go('/sessions'))}>Archive</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {listing && (
      <ul aria-label="Files this session made" className="shrink-0 space-y-0.5 border-b border-ink-200 px-4 py-1.5">
        {files.map(f => (
          <li key={f.path}>
            <button type="button" onClick={() => onOpen(f.path)} className="flex w-full items-baseline gap-2 rounded px-1.5 py-1 text-left hover:bg-ink-50">
              <span className="min-w-0 truncate font-mono text-[12px] text-ink-900">{f.path}</span>
              <span className="ml-auto shrink-0 text-[11px] text-ink-500">{size(f.size)}</span>
            </button>
          </li>
        ))}
      </ul>
    )}
    </>
  );
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const PAGE = /\.(html?|svg)$/i;
const PICTURE = /\.(png|jpe?g|gif|webp)$/i;

/** A file the session made: a page runs in a sandboxed frame with no access to Runner Next; a picture or text shows as itself. */
function FileView({ sessionId, path, onClose }: { sessionId: string; path: string; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    sessionFileUrl(sessionId, path).then(async u => {
      made = u;
      if (!PAGE.test(path) && !PICTURE.test(path)) setText(await fetch(u).then(r => r.text()));
      setUrl(u);
    }, e => setError(message(e)));
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [sessionId, path]);
  const name = path.split(/[\\/]/).at(-1) ?? path;
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="flex h-[85dvh] flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle className="font-mono text-[13px]">{path}</DialogTitle>
          <DialogDescription>{url && <a href={url} download={name} className="text-brand underline">Download</a>}</DialogDescription>
        </DialogHeader>
        <ErrorText error={error} />
        <div className="min-h-0 flex-1 overflow-auto rounded-md border border-ink-200 bg-white">
          {/* A page made for paper: white whatever the app's theme, or its black text is lost on dark. */}
          {url && PAGE.test(path) && <iframe title={path} src={url} sandbox="allow-scripts" className="h-full w-full" style={{ background: '#fff', colorScheme: 'light' }} />}
          {url && PICTURE.test(path) && <img src={url} alt={path} className="mx-auto max-h-full" />}
          {text !== null && <pre className="p-3 font-mono text-[12px] whitespace-pre-wrap">{text}</pre>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Chip({ label, value, locked, hint, tone = 'plain', ...rest }: { label: string; value: string; locked?: boolean; hint?: string; tone?: 'plain' | 'red' } & Record<string, unknown>) {
  const title = [hint, locked && 'Fixed after the first message: start a new session to work somewhere else'].filter(Boolean).join('\n') || undefined;
  return (
    <button type="button" {...rest} aria-label={`${label}: ${value}`} disabled={locked} title={title}
      className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium whitespace-nowrap ${tone === 'red' ? 'bg-rose-50 text-rose-700' : 'bg-ink-100 text-ink-900'} disabled:opacity-80`}>
      {locked ? '🔒' : label === 'Where' ? '📁' : null} {label === 'Skills' && <span className="text-ink-500">Skills:</span>}{value}{!locked && <span className="text-ink-500" aria-hidden>▾</span>}
    </button>
  );
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x));

/** Where, the agent, the access and the skills, on one line on top of the chat. */
function SettingsLine({ session, repos, onRun, setup, onDefaults }: {
  session: SessionState; repos: Repo[]; onRun: (c: SessionUserCommand) => Promise<void>; setup: SessionSetup | null; onDefaults: (skillsOff: string[]) => Promise<unknown>;
}) {
  const items = useMemo<SkillItem[]>(() => skillItems(setup?.runners.map(r => r.setup) ?? []), [setup]);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const kept = setup ? sameSet(setup.defaults.skillsOff, session.skillsOff) && session.skillsOff.length > 0 : false;
  const setOff = (off: string[]) => {
    void onRun({ type: 'configure', skillsOff: off });
    if (kept) void onDefaults(off);
  };
  const agents = useModels();
  // Another agent cannot take over a conversation: only the models of the one it has are left to pick.
  const fixed = session.started || session.continues !== null;
  const agent = { provider: session.provider, model: session.model };
  const [folder, setFolder] = useState<string | null>(null);
  const place = session.place;
  const value = place.kind === 'none' ? 'none' : place.kind === 'repo' ? `repo:${place.repoId}` : 'folder';
  const where = (v: string) => {
    if (v === 'folder') { setFolder(place.kind === 'folder' ? place.path : ''); return; }
    void onRun({ type: 'configure', place: v === 'none' ? { kind: 'none' } : { kind: 'repo', repoId: v.slice(5) } });
  };

  return (
    <div className="shrink-0 border-b border-ink-200 px-4 py-1.5">
      <div role="toolbar" aria-label="Session settings" className="flex items-center gap-1.5 overflow-x-auto">
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={session.started}><Chip label="Where" value={whereLabel(place, repos)} hint={place.kind === 'folder' ? place.path : undefined} locked={session.started} /></DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuRadioGroup value={value} onValueChange={where}>
              <DropdownMenuRadioItem value="none">No folder<span className="ml-auto pl-3 text-[11px] text-ink-500">a folder of its own</span></DropdownMenuRadioItem>
              {repos.length > 0 && <DropdownMenuLabel>Projects</DropdownMenuLabel>}
              {repos.map(r => <DropdownMenuRadioItem key={r.id} value={`repo:${r.id}`}>{r.name}</DropdownMenuRadioItem>)}
              <DropdownMenuSeparator />
              <DropdownMenuRadioItem value="folder">Choose a folder…</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <ModelPicker label="Agent" agents={fixed ? agents.filter(a => a.provider === session.provider) : agents} value={agent}
          project={place.kind === 'repo' ? { id: place.repoId, name: whereLabel(place, repos) } : null}
          trigger={<Chip label="Agent" value={describeAgent(agents, agent)} />}
          onChange={c => { if (c) void onRun({ type: 'configure', ...c }); }} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Chip label="Access" value="Full access" tone="red" /></DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuRadioGroup value="full">
              <DropdownMenuRadioItem value="full">
                <span><span className="block">Full access</span><span className="block text-[11px] text-ink-500">Reads, edits and runs anything; never asks</span></span>
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="ask" disabled>
                <span><span className="block">Ask first</span><span className="block text-[11px] text-ink-500">Not built yet</span></span>
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {cliFor(session.provider) === 'claude' && <Chip label="Skills" value={skillsSummary(session.skillsOff, items)} aria-expanded={skillsOpen} onClick={() => setSkillsOpen(v => !v)} />}
      </div>
      {skillsOpen && (
        <div className="mt-1.5 max-h-72 overflow-y-auto rounded-lg border border-ink-200 bg-white p-2.5">
          <SkillsPicker items={items} off={session.skillsOff} onChange={setOff} note="Takes effect from the next message."
            keep={{ checked: kept, onChange: on => void onDefaults(on ? session.skillsOff : []) }} />
        </div>
      )}
      {folder !== null && (
        <form className="mt-1.5 flex gap-2" onSubmit={e => { e.preventDefault(); void onRun({ type: 'configure', place: { kind: 'folder', path: folder.trim() } }).then(() => setFolder(null)); }}>
          <input aria-label="Folder" autoFocus value={folder} onChange={e => setFolder(e.target.value)} placeholder="Full path on the runner machine, like /Users/you/work/api"
            className={`${inputClass} h-8 flex-1 font-mono text-[12px]`} />
          <Button type="submit" disabled={!folder.trim()}>Use this folder</Button>
          <Button type="button" tone="ghost" onClick={() => setFolder(null)}>Cancel</Button>
        </form>
      )}
    </div>
  );
}

function StatusStrip({ session, agent, onStop }: { session: SessionState; agent: string; onStop: () => void }) {
  let body: ReactNode = null;
  if (session.status === 'waiting') body = <span>Waiting for the runner…</span>;
  else if (session.status === 'working') body = <><span>Working…{session.agentsRunning > 0 && ` · ${agentCount(session.agentsRunning)}`}</span><Button className="ml-auto h-7" onClick={onStop}>Stop</Button></>;
  else if (session.status === 'stopping') body = <span>Stopping…</span>;
  else if (session.agentsRunning > 0) body = <><span className="size-1.5 animate-pulse rounded-full bg-brand" aria-hidden /><span>{agentCount(session.agentsRunning)} in the background. {agent} carries on when they report back; you can keep chatting.</span></>;
  else if (session.lastError) return <div className="border-b border-rose-200 bg-rose-50 px-3 py-1.5 text-[12.5px] text-rose-700">{session.lastError}</div>;
  if (!body) return null;
  return <div className="flex items-center gap-2 border-b border-ink-200 bg-ink-50 px-3 py-1.5 text-[12.5px] text-ink-700">{body}</div>;
}

const AS_YOURS: Record<string, string> = {
  claude: 'Claude as you use it in Claude Code, with your settings, Jira, Chrome and pull requests.',
  codex: 'Codex as you use it yourself, with your settings, connectors and pull requests. It has no Chrome.',
};

function EmptyChat({ agent, name, onPick }: { agent: string; name: string; onPick: (text: string) => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
      <h2 className="text-[20px] font-semibold">What should we do?</h2>
      <p className="max-w-md text-[13px] text-ink-500">{AS_YOURS[agent] ?? `${name} in Claude Code, with your settings, connectors and pull requests.`} It starts in a folder of its own; pick a project above to work in one.</p>
      <div className="mt-2 flex max-w-lg flex-wrap justify-center gap-2">
        {STARTERS.filter(t => agent !== 'codex' || !t.includes('Chrome')).map(t => <button key={t} type="button" onClick={() => onPick(t)} className="rounded-full border border-ink-200 px-3 py-1 text-[12.5px] text-ink-700 hover:bg-ink-50">{t}</button>)}
      </div>
    </div>
  );
}

const JOB_CREATE = 'mcp__runner-next__job_create';
const words = (s: string) => s.replace(/_/g, ' ');
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A job the agent made from the session, where it made it. */
function JobCard({ job }: { job: SessionJob }) {
  const state = [job.phase && capital(words(job.phase)), words(job.status)].filter(Boolean).join(' · ');
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-ink-200 bg-white px-3 py-2 text-[13px]">
      <span aria-hidden className={`size-2 shrink-0 rounded-full ${job.status === 'done' ? 'bg-emerald-500' : job.status === 'cancelled' ? 'bg-ink-300' : 'bg-brand'}`} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="font-mono text-[12px] font-semibold text-ink-900">{job.ticketKey}</span>
          {job.alsoCovers.length > 0 && <span className="font-mono text-[12px] text-ink-500">+{job.alsoCovers.length}</span>}
          {job.title && <span className="truncate font-medium text-ink-900">{job.title}</span>}
        </div>
        <div className="text-[11.5px] text-ink-500"><span className="font-mono">{job.repoId}</span> · {state} · made from this session</div>
      </div>
      <a href={`#/jobs/${encodeURIComponent(job.id)}`} className="shrink-0 text-[12.5px] font-medium text-brand">Open job →</a>
    </div>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const FOLDED = 4;

/** The agent's own session this one continues: its last words, and all of them on asking (board 39). */
function Earlier({ line, agent }: { line: Extract<SessionLine, { kind: 'history' }>; agent: string }) {
  const [all, setAll] = useState(false);
  let body: ReactNode;
  if (line.messages === null) body = <p className="text-ink-500">Bringing in the earlier conversation from {agent}…</p>;
  else if (line.error) body = <p className="text-ink-500">The earlier conversation could not be shown here: {line.error}. {agent} still has all of it.</p>;
  else {
    const shown = all ? line.messages : line.messages.slice(-FOLDED);
    body = (
      <>
        <div className="flex items-center gap-2 text-ink-500">
          <span>Earlier in {agent} · {line.total} message{line.total === 1 ? '' : 's'}{all && line.total > line.messages.length && ` · the last ${line.messages.length} are shown`}</span>
          {line.messages.length > FOLDED && <button type="button" onClick={() => setAll(v => !v)} className="ml-auto text-brand">{all ? 'Show fewer' : 'Show all'}</button>}
        </div>
        <div className="mt-2 space-y-2">
          {shown.map((m, i) => (
            <div key={i} className={m.role === 'you' ? 'ml-auto w-fit max-w-[85%] rounded-lg bg-ink-100 px-2.5 py-1.5 whitespace-pre-wrap' : 'whitespace-pre-wrap text-ink-700'}>{m.text}</div>
          ))}
        </div>
      </>
    );
  }
  return <section aria-label={`Earlier in ${agent}`} className="rounded-lg border border-dashed border-ink-200 px-3 py-2 text-[12.5px]">{body}</section>;
}

/** Steps in a row as one row: what they were, or while the agent works, the step it is on; it opens to every step. */
function Steps({ lines, live }: { lines: StepLine[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const last = lines.at(-1)!;
  const failed = lines.some(stepFailed);
  return (
    <div className="text-[12.5px] text-ink-500">
      <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)} className="flex w-full min-w-0 items-baseline gap-2 rounded px-0.5 text-left hover:bg-ink-50">
        <span aria-hidden className="w-3 shrink-0">{open ? '▾' : '▸'}</span>
        {live
          ? <span className="flex min-w-0 items-center gap-1.5"><span aria-hidden className="size-1.5 shrink-0 animate-pulse rounded-full bg-brand" /><span className="truncate"><span className="font-medium text-ink-700">Working · {stepLabel(last)}</span> · <span className="font-mono">{stepText(last)}</span></span><span className="shrink-0">({lines.length} steps)</span></span>
          : <span className={`truncate ${failed ? 'text-rose-600' : ''}`}>{stepsSummary(lines)}</span>}
      </button>
      {open && <div className="mt-1 space-y-1 border-l border-ink-200 pl-3">{lines.map(l => <Line key={l.key} line={l} agent="" />)}</div>}
    </div>
  );
}

function Line({ line, agent }: { line: SessionLine; agent: string }) {
  if (line.kind === 'history') return <Earlier line={line} agent={agent} />;
  if (line.kind === 'continued') return <div className="flex items-center gap-2 text-[11.5px] text-ink-500"><span className="h-px flex-1 bg-ink-200" />Continued in Runner Next · {when(line.at)}<span className="h-px flex-1 bg-ink-200" /></div>;
  if (line.kind === 'you') {
    return (
      <div className="ml-auto flex w-fit max-w-[85%] flex-col items-end">
        {line.from && <p className="mb-1 text-[11.5px] text-ink-500">From session <a href={`#${sessionPath(line.from.id)}`} className="font-medium text-brand-text hover:underline">{line.from.title}</a></p>}
        {line.files && <MessageFiles jobId="" files={line.files} load={(_, uploadId) => ownUploadObjectUrl(uploadId)} />}
        {line.text && <div className="rounded-xl bg-ink-100 px-3 py-2 text-[14px] whitespace-pre-wrap">{line.text}</div>}
      </div>
    );
  }
  if (line.kind === 'agent') return <div className="text-[14px]"><Markdown text={line.text} /></div>;
  if (line.kind === 'tool') {
    return (
      <div className="flex min-w-0 items-baseline gap-2 text-[12.5px] text-ink-500">
        <span aria-hidden className={line.ok === false ? 'text-rose-600' : ''}>{line.ok === false ? '✕' : '›'}</span>
        <span className="shrink-0 font-medium text-ink-700">{line.label}</span>
        <span className="truncate font-mono">{line.summary}</span>
      </div>
    );
  }
  if (line.kind === 'own') return <div className="flex items-center gap-2 text-[11.5px] text-ink-500"><span className="h-px flex-1 bg-ink-200" />{agent} carried on by itself<span className="h-px flex-1 bg-ink-200" /></div>;
  if (line.kind === 'task') {
    const mark = { running: '◌', completed: '✓', failed: '✕', stopped: '■' }[line.state];
    return (
      <div className="flex min-w-0 items-baseline gap-2 rounded-md border border-ink-200 px-2.5 py-1.5 text-[12.5px]">
        <span aria-hidden className={line.state === 'running' ? 'animate-pulse text-brand' : line.state === 'failed' ? 'text-rose-600' : 'text-ink-500'}>{mark}</span>
        <span className="shrink-0 font-medium text-ink-700">{line.what === 'agent' ? 'Agent' : 'Command'}</span>
        <span className="min-w-0 max-w-[60%] truncate text-ink-900">{line.description}</span>
        {line.summary && <span className="min-w-0 flex-1 truncate text-ink-500" title={line.summary}>· {line.summary}</span>}
        <span className="ml-auto shrink-0 text-ink-500">{line.state}</span>
      </div>
    );
  }
  return <div className={`rounded-md px-3 py-1.5 text-[12.5px] ${line.tone === 'error' ? 'bg-rose-50 text-rose-700' : 'bg-ink-50 text-ink-500'}`}>{line.text}</div>;
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 60 ? `${Math.max(m, 1)} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
};

/** Pick one of your Claude Code or Codex sessions on a runner's computer; the runner lists them when asked (board 39). */
function ContinueDialog({ runners, onClose, onPick }: {
  runners: SessionSetup['runners']; onClose: () => void; onPick: (runnerId: string, row: PastSession) => void;
}) {
  const [runnerId, setRunnerId] = useState(runners[0]?.id ?? '');
  const [rows, setRows] = useState<PastSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<PastSession | null>(null);

  useEffect(() => {
    if (!runnerId) return;
    let live = true;
    setRows(null);
    setError(null);
    setPicked(null);
    void (async () => {
      try {
        const requestId = await api.askAgentSessions(runnerId);
        for (;;) {
          const r = await api.sessionRequest(requestId);
          if (!live) return;
          if (r.status === 'done') { setRows(r.result.sessions ?? []); return; }
          if (r.status === 'failed') { setError(r.error); return; }
          await new Promise(res => setTimeout(res, 1000));
        }
      } catch (e) {
        if (live) setError(message(e));
      }
    })();
    return () => { live = false; };
  }, [runnerId]);

  const q = filter.trim().toLowerCase();
  const shown = (rows ?? []).filter(r => !q || r.title.toLowerCase().includes(q) || (r.cwd ?? '').toLowerCase().includes(q));
  const runnerName = runners.find(r => r.id === runnerId)?.name ?? runnerId;
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Continue an earlier session</DialogTitle>
          <DialogDescription>Your Claude Code and Codex sessions on {runnerName}, from their apps, the terminal and your editor.</DialogDescription>
        </DialogHeader>
        {runners.length === 0 && <p className="text-[13px] text-ink-500">No runner has checked in yet. Start a runner on the computer where you use Claude Code or Codex.</p>}
        <div className="flex gap-2">
          <input aria-label="Search sessions" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Search titles and folders" className={`${inputClass} h-8 flex-1`} />
          {runners.length > 1 && (
            <select aria-label="Runner" value={runnerId} onChange={e => setRunnerId(e.target.value)} className={`${inputClass} h-8 w-40`}>
              {runners.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          )}
        </div>
        <ErrorText error={error} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {rows === null && !error && runners.length > 0 && <p className="py-3 text-[13px] text-ink-500">Asking {runnerName}…</p>}
          {rows?.length === 0 && <p className="py-3 text-[13px] text-ink-500">No Claude Code or Codex sessions on {runnerName}.</p>}
          {shown.map(r => (
            <button key={`${r.provider}:${r.id}`} type="button" aria-pressed={picked?.id === r.id} disabled={!r.cwd} onClick={() => setPicked(r)}
              className={`grid w-full grid-cols-[1fr_auto] gap-x-3 rounded-md px-2.5 py-2 text-left disabled:opacity-50 ${picked?.id === r.id ? 'bg-brand/10' : 'hover:bg-ink-50'}`}>
              <span className="flex min-w-0 items-baseline gap-1.5"><span className="truncate text-[13px] font-medium text-ink-900">{r.title}</span><span className="shrink-0 text-[11px] text-ink-500">{agentName(r.provider)}</span></span>
              <span className="text-right text-[11.5px] text-ink-500">{ago(r.lastModified)}{r.size !== null && ` · ${size(r.size)}`}</span>
              <span className="truncate font-mono text-[11.5px] text-ink-500">{r.cwd ?? 'no folder'}{r.branch && ` · ${r.branch}`}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 border-t border-ink-200 pt-3">
          <span className="text-[12px] text-ink-500">Runner Next continues a copy: the session stays where it was, and both can go on.</span>
          <Button className="ml-auto" tone="ghost" onClick={onClose}>Cancel</Button>
          <Button tone="primary" disabled={!picked} onClick={() => picked && onPick(runnerId, picked)}>Continue here</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
