import { z } from 'zod';
import type { Actor } from './events.js';
import type { MessageAttachment, MessageFromSession } from './attachments.js';
import { agentName } from './makers.js';
import type { ProviderName } from './schemas.js';

/** Where a session works (plan 66): a folder of its own, a repo's checkout on the runner, or any folder there. */
export type SessionPlace = { kind: 'none' } | { kind: 'repo'; repoId: string } | { kind: 'folder'; path: string };
export type SessionAccess = 'full' | 'ask';
export type SessionStatus = 'idle' | 'waiting' | 'working' | 'stopping';
export type SessionTurnEnd = 'completed' | 'interrupted' | 'error' | 'usage_limit';

/** What the runner reports from a turn; a tool use carries a one-line summary of its input, not the input. */
export type SessionActivity =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; summary: string }
  | { kind: 'tool_result'; id: string; ok: boolean }
  /** An agent or background command Claude started; the same id comes again as it ends. */
  | { kind: 'agent'; id: string; what: 'agent' | 'command'; description: string; state: SessionAgentState; summary?: string };

export type SessionAgentState = 'running' | 'completed' | 'failed' | 'stopped';

/** The agents whose own earlier sessions a session can continue. */
export const CONTINUABLE = ['claude', 'codex'] as const;
export type ContinuableAgent = (typeof CONTINUABLE)[number];

/** A message of the agent session a session continues, as text: the tool calls are left out. */
export interface SessionHistoryMessage { role: 'you' | ContinuableAgent; text: string; at: string | null }

/** What a session has turned off of the person's Claude setup: a skill, a plugin with its hooks, or their own CLAUDE.md. */
const SKILL_OFF = /^(skill|plugin):.+$|^claude-md$/;
export const SkillsOffSchema = z.array(z.string().max(300)).max(500);

export function checkSkillsOff(list: string[]): string[] {
  const unknown = list.find(k => !SKILL_OFF.test(k));
  if (unknown !== undefined) throw new SessionError('session_skill_unknown', `"${unknown}" is not a skill, a plugin or claude-md`);
  return [...new Set(list)];
}

export const SessionPlaceSchema: z.ZodType<SessionPlace> = z.union([
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('repo'), repoId: z.string().min(1) }),
  z.object({ kind: z.literal('folder'), path: z.string().min(1) }),
]);

export const SessionActivitySchema: z.ZodType<SessionActivity> = z.union([
  z.object({ kind: z.literal('text'), text: z.string() }),
  z.object({ kind: z.literal('tool'), id: z.string(), name: z.string(), summary: z.string() }),
  z.object({ kind: z.literal('tool_result'), id: z.string(), ok: z.boolean() }),
  z.object({
    kind: z.literal('agent'), id: z.string(), what: z.enum(['agent', 'command']), description: z.string(),
    state: z.enum(['running', 'completed', 'failed', 'stopped']), summary: z.string().optional(),
  }),
]);

type Body =
  | { type: 'session.created'; provider: ProviderName; model: string }
  | { type: 'session.configured'; place?: SessionPlace; provider?: ProviderName; model?: string; access?: SessionAccess; skillsOff?: string[] }
  /**
   * The session continues one the agent had on its runner, in that session's folder (board 39). `claudeSessionId` is
   * the agent's own id for it, stored under that name since only Claude's could be continued; no `provider` is Claude.
   */
  | { type: 'session.continued'; claudeSessionId: string; provider?: ContinuableAgent; path: string; runnerId: string; title: string }
  | { type: 'history.imported'; messages: SessionHistoryMessage[]; total: number; error?: string }
  | { type: 'session.renamed'; title: string }
  /** `fromSession`: the agent of another session wrote it, not the person (plan 77). */
  | { type: 'message.sent'; text: string; files?: MessageAttachment[]; fromSession?: MessageFromSession }
  /**
   * `upToSeq`: the last message this turn takes; later ones wait for the next turn. `null`: Claude carried on by
   * itself, as when an agent it started reported back. `resumed`: the conversation's process was started again,
   * so agents of the old one are gone.
   */
  | { type: 'turn.started'; upToSeq: number | null; resumed?: boolean }
  | { type: 'turn.activity'; items: SessionActivity[] }
  | { type: 'turn.ended'; reason: SessionTurnEnd; usd: number | null; providerSessionId: string | null; error?: string }
  | { type: 'stop.requested' }
  | { type: 'session.archived' };

export type SessionEventBody = Body & { sessionId: string; at: string; actor: Actor };
export type SessionEvent = SessionEventBody & { seq: number };

export type SessionCommand =
  | { type: 'create'; sessionId: string; provider?: ProviderName; model: string }
  | { type: 'configure'; place?: SessionPlace; provider?: ProviderName; model?: string; access?: SessionAccess; skillsOff?: string[] }
  | { type: 'continue'; agentSessionId: string; provider: ContinuableAgent; path: string; runnerId: string; title: string }
  | { type: 'importHistory'; messages: SessionHistoryMessage[]; total: number; error?: string }
  | { type: 'rename'; title: string }
  | { type: 'send'; text: string; files?: MessageAttachment[]; fromSession?: MessageFromSession }
  | { type: 'startTurn'; upToSeq: number | null; resumed?: boolean }
  | { type: 'record'; items: SessionActivity[] }
  | { type: 'endTurn'; reason: SessionTurnEnd; usd: number | null; providerSessionId: string | null; error?: string }
  | { type: 'stop' }
  | { type: 'archive' };

export interface SessionState {
  id: string;
  title: string;
  place: SessionPlace;
  /** The agent; fixed after the first message, since another agent cannot take over its conversation. */
  provider: ProviderName;
  model: string;
  access: SessionAccess;
  status: SessionStatus;
  /** The runner that took the last turn; the next turns go to it while it has the conversation. */
  runnerId: string | null;
  /** The runner running a turn now. */
  turnRunner: string | null;
  /** A message was sent: where the session works is fixed from then on. */
  started: boolean;
  providerSessionId: string | null;
  /** Messages no turn has taken yet. */
  pending: Array<{ seq: number; text: string; files?: MessageAttachment[]; fromSession?: MessageFromSession; at: string }>;
  /** The last messages a turn took hold one from another session's agent: what it does then is not the person's word. */
  askedByAgent: boolean;
  usd: number;
  turns: number;
  /** Agents and background commands still running, in or between turns. */
  agentsRunning: number;
  lastError: string | null;
  archived: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastSeq: number;
  /** The person's skills, plugins and CLAUDE.md this session has turned off; everything else is on. */
  skillsOff: string[];
  /** The agent's own session this one continues; the first turn resumes a copy of it. */
  continues: { agentSessionId: string } | null;
  /** Whether the earlier conversation of the continued session has come in. */
  historyImported: boolean;
}

export type SessionErrorCode =
  | 'session_not_found' | 'session_place_locked' | 'session_archived' | 'session_busy' | 'session_empty_message'
  | 'session_not_working' | 'session_nothing_waiting' | 'session_folder_relative' | 'session_access_unavailable' | 'session_exists'
  | 'session_file_not_found' | 'session_skill_unknown' | 'session_not_continued' | 'session_history_taken' | 'session_agent_locked';

export class SessionError extends Error {
  constructor(public code: SessionErrorCode, message: string) {
    super(message);
    this.name = 'SessionError';
  }
}

const NEW_TITLE = 'New session';

function titleFrom(text: string): string {
  const line = text.trim().split('\n')[0]!.trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** The session as its events say it is. Nothing else sets the status. */
export function reduceSession(events: SessionEvent[]): SessionState {
  const first = events[0];
  if (!first || first.type !== 'session.created') throw new SessionError('session_not_found', 'a session starts with session.created');
  const s: SessionState = {
    id: first.sessionId, title: NEW_TITLE, place: { kind: 'none' }, provider: first.provider, model: first.model, access: 'full',
    status: 'idle', runnerId: null, turnRunner: null, started: false, providerSessionId: null, pending: [], askedByAgent: false, usd: 0, turns: 0, agentsRunning: 0, lastError: null, archived: false,
    createdBy: first.actor.id, createdAt: first.at, updatedAt: first.at, lastSeq: first.seq, skillsOff: [], continues: null, historyImported: false,
  };
  let titled = false;
  let stopAsked = false;
  const agents = new Map<string, SessionAgentState>();
  for (const e of events.slice(1)) {
    s.updatedAt = e.at;
    s.lastSeq = e.seq;
    switch (e.type) {
      case 'session.configured':
        if (e.place) s.place = e.place;
        // A model belongs to its agent: another agent without one starts on its own default.
        if (e.provider && e.provider !== s.provider) { s.provider = e.provider; s.model = ''; }
        if (e.model) s.model = e.model;
        if (e.access) s.access = e.access;
        if (e.skillsOff) s.skillsOff = e.skillsOff;
        break;
      case 'session.continued':
        s.place = { kind: 'folder', path: e.path };
        s.runnerId = e.runnerId;
        s.title = e.title;
        titled = true;
        if (e.provider) s.provider = e.provider;
        s.continues = { agentSessionId: e.claudeSessionId };
        break;
      case 'history.imported':
        s.historyImported = true;
        break;
      case 'session.renamed':
        s.title = e.title;
        titled = true;
        break;
      case 'message.sent':
        s.pending.push({ seq: e.seq, text: e.text, ...(e.files?.length ? { files: e.files } : {}), ...(e.fromSession ? { fromSession: e.fromSession } : {}), at: e.at });
        s.started = true;
        if (!titled) { s.title = titleFrom(e.text.trim() ? e.text : e.files![0]!.name); titled = true; }
        break;
      case 'turn.started':
        s.turnRunner = e.actor.id;
        s.runnerId = e.actor.id;
        if (e.upToSeq !== null) {
          const upTo = e.upToSeq;
          s.askedByAgent = s.pending.some(m => m.seq <= upTo && m.fromSession);
          s.pending = s.pending.filter(m => m.seq > upTo);
        }
        if (e.resumed) agents.clear();
        s.lastError = null;
        break;
      case 'turn.ended':
        s.turnRunner = null;
        stopAsked = false;
        s.turns += 1;
        if (e.usd !== null) s.usd += e.usd;
        if (e.providerSessionId) s.providerSessionId = e.providerSessionId;
        s.lastError = e.reason === 'error' || e.reason === 'usage_limit' ? e.error ?? 'The turn failed.' : null;
        break;
      case 'stop.requested':
        // Before a runner takes them, a stop withdraws the waiting messages.
        if (s.turnRunner) stopAsked = true;
        else s.pending = [];
        break;
      case 'turn.activity':
        for (const item of e.items) if (item.kind === 'agent') agents.set(item.id, item.state);
        break;
      case 'session.archived':
        s.archived = true;
        break;
      default:
        break;
    }
  }
  s.agentsRunning = [...agents.values()].filter(a => a === 'running').length;
  s.status = s.turnRunner ? (stopAsked ? 'stopping' : 'working') : s.pending.length ? 'waiting' : 'idle';
  return s;
}

const ABSOLUTE = /^(\/|[A-Za-z]:[\\/]|\\\\)/;

export interface SessionContext { now: string; actor: Actor }

/** A command as events, or a refusal with a code. */
export function decideSession(state: SessionState | null, c: SessionCommand, ctx: SessionContext): SessionEventBody[] {
  const base = { at: ctx.now, actor: ctx.actor };
  if (c.type === 'create') {
    if (state) throw new SessionError('session_exists', `session ${c.sessionId} already exists`);
    return [{ ...base, sessionId: c.sessionId, type: 'session.created', provider: c.provider ?? 'claude', model: c.model }];
  }
  if (!state) throw new SessionError('session_not_found', 'no such session');
  const ev = (body: Body): SessionEventBody[] => [{ ...base, sessionId: state.id, ...body }];
  const runnerHolds = () => {
    if (state.turnRunner !== ctx.actor.id) throw new SessionError('session_busy', 'this runner does not hold the session\'s turn');
  };
  switch (c.type) {
    case 'configure': {
      if (state.archived) throw new SessionError('session_archived', 'the session is archived');
      if (c.place) {
        if (state.started)
          throw new SessionError('session_place_locked', 'where a session works is fixed after its first message; start a new session to work somewhere else');
        if (c.place.kind === 'folder' && !ABSOLUTE.test(c.place.path))
          throw new SessionError('session_folder_relative', 'give the folder as a full path on the runner machine');
      }
      if (c.provider && c.provider !== state.provider && (state.started || state.continues))
        throw new SessionError('session_agent_locked', `this session's conversation is with ${agentName(state.provider)}; start a new session for ${agentName(c.provider)}`);
      if (c.access === 'ask') throw new SessionError('session_access_unavailable', 'Ask first is not built yet; sessions run with full access');
      return ev({
        type: 'session.configured', ...(c.place ? { place: c.place } : {}), ...(c.provider ? { provider: c.provider } : {}), ...(c.model ? { model: c.model } : {}), ...(c.access ? { access: c.access } : {}),
        ...(c.skillsOff ? { skillsOff: checkSkillsOff(c.skillsOff) } : {}),
      });
    }
    case 'continue':
      if (state.archived) throw new SessionError('session_archived', 'the session is archived');
      if (state.started || state.continues)
        throw new SessionError('session_place_locked', 'a session continues an earlier one only before its first message; start a new session for another');
      if (!ABSOLUTE.test(c.path)) throw new SessionError('session_folder_relative', 'give the folder as a full path on the runner machine');
      return ev({ type: 'session.continued', claudeSessionId: c.agentSessionId, ...(c.provider === 'claude' ? {} : { provider: c.provider }), path: c.path, runnerId: c.runnerId, title: titleFrom(c.title) || NEW_TITLE });
    case 'importHistory':
      if (!state.continues) throw new SessionError('session_not_continued', 'this session does not continue an earlier one');
      if (state.runnerId !== ctx.actor.id) throw new SessionError('session_busy', 'the session it continues is on another runner');
      if (state.historyImported) throw new SessionError('session_history_taken', 'the earlier conversation has come in already');
      return ev({ type: 'history.imported', messages: c.messages, total: c.total, ...(c.error ? { error: c.error } : {}) });
    case 'rename': {
      const title = c.title.trim();
      if (!title) throw new SessionError('session_empty_message', 'a title cannot be empty');
      return ev({ type: 'session.renamed', title: title.slice(0, 120) });
    }
    case 'send':
      if (state.archived) throw new SessionError('session_archived', 'the session is archived');
      if (!c.text.trim() && !c.files?.length) throw new SessionError('session_empty_message', 'write a message or add a file first');
      return ev({ type: 'message.sent', text: c.text, ...(c.files?.length ? { files: c.files } : {}), ...(c.fromSession ? { fromSession: c.fromSession } : {}) });
    case 'startTurn':
      if (state.turnRunner) throw new SessionError('session_busy', 'another turn is running');
      if (c.upToSeq !== null && !state.pending.some(m => m.seq <= c.upToSeq!)) throw new SessionError('session_nothing_waiting', 'no message waits for this turn');
      return ev({ type: 'turn.started', upToSeq: c.upToSeq, ...(c.resumed ? { resumed: true } : {}) });
    case 'record':
      runnerHolds();
      return c.items.length ? ev({ type: 'turn.activity', items: c.items }) : [];
    case 'endTurn':
      runnerHolds();
      return ev({ type: 'turn.ended', reason: c.reason, usd: c.usd, providerSessionId: c.providerSessionId, ...(c.error ? { error: c.error } : {}) });
    case 'stop':
      if (state.status === 'idle') throw new SessionError('session_not_working', 'nothing is running');
      if (state.status === 'stopping') return [];
      return ev({ type: 'stop.requested' });
    case 'archive':
      return state.archived ? [] : ev({ type: 'session.archived' });
  }
}
