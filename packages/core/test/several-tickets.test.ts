import { describe, it, expect } from 'vitest';
import { decide, CommandError, allowedActions, replay, reduce, REDUCER_VERSION, type JobState, type OperatorCommand, type JobEvent } from '../src/index.js';
import { user, ev, upTo, config } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const planGate = () => replay(upTo(5));
const apply = (state: JobState, events: JobEvent[]) => events.reduce(reduce, state);
const add = (state: JobState, ticketKey: string) =>
  decide(state, { type: 'addTicket', ticketKey, messageId: 'm7', body: `Added ${ticketKey} to this job.` } as OperatorCommand, ctx);
const refusal = (f: () => unknown) => { try { f(); return 'accepted'; } catch (e) { if (e instanceof CommandError) return e.code; throw e; } };

describe('several tickets in one job (plan 64)', () => {
  it('a job is created with the tickets it also covers; an older job covers none', () => {
    const [created] = decide(null, { type: 'createJob', jobId: 'j1', ticketKey: 'ABC-1', alsoCovers: ['ABC-2', 'XYZ-9'], repoId: 'repo-1', templateId: 'standard', config } as OperatorCommand, ctx);
    expect(created).toMatchObject({ type: 'job.created', alsoCovers: ['ABC-2', 'XYZ-9'] });
    expect(reduce(null, created!).alsoCovers).toEqual(['ABC-2', 'XYZ-9']);
    expect(replay(upTo(1)).alsoCovers).toEqual([]);
    expect(REDUCER_VERSION).toBeGreaterThanOrEqual(17);
  });

  it('at the plan approval a ticket is added and the chat is asked to cover it in the plan', () => {
    const s = planGate();
    expect(allowedActions(s)).toContain('addTicket');
    const events = add(s, 'ABC-7');
    expect(events.map(e => e.type)).toEqual(['job.ticket_added', 'message.queued']);
    expect(events[1]).toMatchObject({ messageId: 'm7', body: 'Added ABC-7 to this job.' });
    expect(apply(s, events)).toMatchObject({ alsoCovers: ['ABC-7'], status: 'waiting', gate: 'plan' });
  });

  it('a ticket is added only at the plan approval, once, and up to five besides the main one', () => {
    expect(refusal(() => add(replay(upTo(7)), 'ABC-7'))).toBe('not_allowed_in_status');
    expect(allowedActions(replay(upTo(7)))).not.toContain('addTicket');
    expect(refusal(() => add(planGate(), 'ABC-1'))).toBe('ticket_already_in_job');
    let s = planGate();
    for (const k of ['ABC-2', 'ABC-3', 'ABC-4', 'ABC-5', 'ABC-6']) s = apply(s, add(s, k));
    expect(refusal(() => add(s, 'ABC-2'))).toBe('ticket_already_in_job');
    expect(refusal(() => add(s, 'ABC-8'))).toBe('too_many_tickets');
  });

  it('the created job refuses a repeat, the main key again, or more than five', () => {
    const create = (alsoCovers: string[]) => refusal(() => decide(null, { type: 'createJob', jobId: 'j1', ticketKey: 'ABC-1', alsoCovers, repoId: 'repo-1', templateId: 'standard', config } as OperatorCommand, ctx));
    expect(create(['ABC-1'])).toBe('ticket_already_in_job');
    expect(create(['ABC-2', 'ABC-2'])).toBe('ticket_already_in_job');
    expect(create(['ABC-2', 'ABC-3', 'ABC-4', 'ABC-5', 'ABC-6', 'ABC-7'])).toBe('too_many_tickets');
  });

  it('replays a ticket added by an event', () => {
    const s = reduce(planGate(), ev({ type: 'job.ticket_added', ticketKey: 'ABC-9' }, { actor: user }));
    expect(s.alsoCovers).toEqual(['ABC-9']);
  });
});
