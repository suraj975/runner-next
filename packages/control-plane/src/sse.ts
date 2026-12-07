import type { JobId } from '@runner-next/core';
import type { ServerResponse } from 'node:http';
import type { StoredActivity, StoredEvent } from './store.js';

type Topic = JobId | '*';

export class EventBus {
  private readonly events = new Map<Topic, Set<(e: StoredEvent) => void>>();
  private readonly activity = new Map<Topic, Set<(a: StoredActivity) => void>>();

  publish(jobId: JobId, events: StoredEvent[]): void {
    for (const e of events) {
      for (const fn of this.events.get(jobId) ?? []) fn(e);
      for (const fn of this.events.get('*') ?? []) fn(e);
    }
  }

  publishActivity(jobId: JobId, items: StoredActivity[]): void {
    for (const a of items) {
      for (const fn of this.activity.get(jobId) ?? []) fn(a);
      for (const fn of this.activity.get('*') ?? []) fn(a);
    }
  }

  subscribe(jobId: Topic, fn: (e: StoredEvent) => void): () => void {
    return add(this.events, jobId, fn);
  }

  subscribeActivity(jobId: Topic, fn: (a: StoredActivity) => void): () => void {
    return add(this.activity, jobId, fn);
  }
}

function add<T>(map: Map<Topic, Set<T>>, topic: Topic, fn: T): () => void {
  let set = map.get(topic);
  if (!set) map.set(topic, set = new Set());
  set.add(fn);
  return () => { set.delete(fn); };
}

/** Writes SSE headers and returns helpers; the caller owns the subscriptions. */
export function openSse(res: ServerResponse, onClose: () => void) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'access-control-allow-origin': '*',
  });
  res.write(': connected\n\n');
  const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
  res.on('close', () => { clearInterval(keepAlive); onClose(); });
  return {
    event(e: StoredEvent) { res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`); },
    activity(a: StoredActivity) { res.write(`event: activity\ndata: ${JSON.stringify(a)}\n\n`); },
  };
}
