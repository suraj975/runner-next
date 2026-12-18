import type { SessionEvent } from '@runner-next/core';
import { loadSettings, type ActivityItem, type StoredEvent } from './api';

export interface StreamHandlers {
  onEvent(e: StoredEvent): void;
  onActivity(a: ActivityItem): void;
  onState?(connected: boolean): void;
}

export function streamJob(jobId: string, afterSeq: number, handlers: StreamHandlers): () => void {
  return stream(`/jobs/${jobId}/stream`, afterSeq, handlers);
}

/** A session's events as they are stored (plan 66). */
export function streamSession(id: string, afterSeq: number, onEvent: (e: SessionEvent) => void): () => void {
  return stream(`/sessions/${encodeURIComponent(id)}/stream`, afterSeq, { onEvent: e => onEvent(e as unknown as SessionEvent), onActivity: () => {} });
}

/** SSE over fetch, so the bearer token travels in a header rather than the URL. Reconnects from the last seq. */
function stream(path: string, afterSeq: number, handlers: StreamHandlers): () => void {
  const ctrl = new AbortController();
  let lastId = afterSeq;
  const settings = loadSettings();

  async function connect(): Promise<void> {
    if (!settings) return;
    const res = await fetch(`${settings.url.replace(/\/$/, '')}${path}`, {
      headers: { authorization: `Bearer ${settings.token}`, ...(lastId ? { 'last-event-id': String(lastId) } : {}) },
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
    handlers.onState?.(true);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        let name = 'message';
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event: ')) name = line.slice(7);
          else if (line.startsWith('data: ')) data += line.slice(6);
          else if (line.startsWith('id: ')) lastId = Number(line.slice(4));
        }
        if (!data) continue;
        if (name === 'activity') handlers.onActivity(JSON.parse(data));
        else handlers.onEvent(JSON.parse(data));
      }
    }
  }

  void (async () => {
    while (!ctrl.signal.aborted) {
      try {
        await connect();
      } catch {
        // reconnect below
      }
      handlers.onState?.(false);
      if (!ctrl.signal.aborted) await new Promise(r => setTimeout(r, 2000));
    }
  })();

  return () => ctrl.abort();
}
