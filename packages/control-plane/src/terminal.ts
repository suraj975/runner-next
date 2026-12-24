import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { BROWSER_CHECK_ACTOR, type JobId } from '@runner-next/core';
import type { EventStore } from './store.js';
import type { LeaseStore } from './leases.js';

/**
 * Frames: runner → viewers `o` (output) and `exit`; driver → runner `i` (input) and `r` (resize); control plane →
 * runner `redraw` when a page joins.
 */
export type TerminalFrame =
  | { t: 'o'; d: string } | { t: 'exit'; code: number }
  | { t: 'i'; d: string } | { t: 'r'; cols: number; rows: number } | { t: 'redraw' }
  | { t: 'hello'; driver: boolean; live: boolean } | { t: 'closed' };

/** Whose terminal a job has open, since when, and when it last printed anything. */
export interface TerminalTimes { agent: string; openedAt: string; lastOutputAt: string | null }

const SCROLLBACK = 256 * 1024;
export const TERMINAL_PROTOCOL = 'rn.terminal';
const BEARER_PREFIX = 'rn.bearer.';

/** A browser cannot set headers on a WebSocket, so it offers its token as a second subprotocol. */
export function bearerFromProtocols(header: string | string[] | undefined): string | undefined {
  const offered = (Array.isArray(header) ? header.join(',') : header ?? '').split(',').map(s => s.trim());
  const token = offered.find(p => p.startsWith(BEARER_PREFIX))?.slice(BEARER_PREFIX.length);
  return token ? `Bearer ${token}` : undefined;
}

const send = (ws: WebSocket, f: TerminalFrame) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(f)); };

function parse(raw: unknown): TerminalFrame | null {
  try {
    const f = JSON.parse(String(raw)) as TerminalFrame;
    return f && typeof f === 'object' && typeof f.t === 'string' ? f : null;
  } catch {
    return null;
  }
}

/** Relays one terminal per job between the runner that holds the lease and the operators watching it. */
export class TerminalHub {
  private readonly runners = new Map<JobId, WebSocket>();
  private readonly viewers = new Map<JobId, Set<{ ws: WebSocket; actorId: string }>>();
  private readonly scrollback = new Map<JobId, string>();
  private readonly opened = new Map<JobId, TerminalTimes>();

  constructor(private readonly store: EventStore) {}

  live(jobId: JobId): boolean {
    return this.runners.has(jobId);
  }

  times(jobId: JobId): TerminalTimes | null {
    return this.opened.get(jobId) ?? null;
  }

  /** The operator who attached types; a check session the system started has no one operator, so anyone signed in may. */
  private drives(jobId: JobId, actorId: string): boolean {
    const by = this.store.load(jobId)?.terminal?.by ?? null;
    return by === actorId || by === BROWSER_CHECK_ACTOR;
  }

  private broadcast(jobId: JobId, f: TerminalFrame): void {
    for (const v of this.viewers.get(jobId) ?? []) send(v.ws, f);
  }

  addRunner(jobId: JobId, ws: WebSocket, agent: string): void {
    this.runners.get(jobId)?.close(4409, 'replaced');
    this.runners.set(jobId, ws);
    this.scrollback.set(jobId, '');
    const times: TerminalTimes = { agent, openedAt: new Date().toISOString(), lastOutputAt: null };
    this.opened.set(jobId, times);
    for (const v of this.viewers.get(jobId) ?? []) send(v.ws, { t: 'hello', driver: this.drives(jobId, v.actorId), live: true });
    ws.on('message', raw => {
      const f = parse(raw);
      if (f?.t === 'o') {
        times.lastOutputAt = new Date().toISOString();
        const buf = (this.scrollback.get(jobId) ?? '') + f.d;
        this.scrollback.set(jobId, buf.length > SCROLLBACK ? buf.slice(buf.length - SCROLLBACK) : buf);
        this.broadcast(jobId, f);
      } else if (f?.t === 'exit') this.broadcast(jobId, f);
    });
    ws.on('close', () => {
      if (this.runners.get(jobId) !== ws) return;
      this.runners.delete(jobId);
      this.opened.delete(jobId);
      this.broadcast(jobId, { t: 'closed' });
    });
  }

  addViewer(jobId: JobId, ws: WebSocket, actorId: string): void {
    const set = this.viewers.get(jobId) ?? new Set();
    this.viewers.set(jobId, set);
    const entry = { ws, actorId };
    set.add(entry);
    send(ws, { t: 'hello', driver: this.drives(jobId, actorId), live: this.live(jobId) });
    const past = this.scrollback.get(jobId);
    if (past && this.live(jobId)) send(ws, { t: 'o', d: past });
    // A full-screen program (Claude Code, Codex) draws once and then sends changes, so the replay alone can show a
    // blank or broken screen; the runner makes it repaint everything for the page that just joined.
    const runner = this.runners.get(jobId);
    if (runner) send(runner, { t: 'redraw' });
    ws.on('message', raw => {
      const f = parse(raw);
      if (!f || (f.t !== 'i' && f.t !== 'r')) return;
      // Only the operator who attached may type; everyone else watches.
      if (!this.drives(jobId, actorId)) return;
      const runner = this.runners.get(jobId);
      if (runner) send(runner, f);
    });
    ws.on('close', () => set.delete(entry));
  }
}

export function registerTerminalRoutes(app: FastifyInstance, deps: { hub: TerminalHub; leases: LeaseStore; store: EventStore }): void {
  void app.register(websocket, { options: { handleProtocols: (protocols: Set<string>) => protocols.has(TERMINAL_PROTOCOL) ? TERMINAL_PROTOCOL : false } });
  void app.register(async scope => {
    scope.get<{ Params: { id: string }; Querystring: { generation?: string; agent?: string } }>('/runner/jobs/:id/terminal', { websocket: true, config: { role: 'runner' } }, (socket, req) => {
      const jobId = req.params.id as JobId;
      const lease = deps.leases.get(jobId);
      if (!lease || lease.holderId !== req.actor.id || lease.generation !== Number(req.query.generation)) {
        socket.close(4409, 'stale_lease');
        return;
      }
      deps.hub.addRunner(jobId, socket, req.query.agent ?? 'claude');
    });
    scope.get<{ Params: { id: string } }>('/jobs/:id/terminal', { websocket: true }, (socket, req) => {
      const jobId = req.params.id as JobId;
      if (!deps.store.load(jobId)) {
        socket.close(4404, 'job_not_found');
        return;
      }
      deps.hub.addViewer(jobId, socket, req.actor.id);
    });
  });
}
