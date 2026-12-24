import { describe, expect, it } from 'vitest';
import { decideSession, reduceSession, SessionError, type SessionEvent, type SessionCommand } from '../src/sessions.js';

const user = { kind: 'user' as const, id: 'u1' };
const runner = { kind: 'runner' as const, id: 'r1' };
const at = '2026-12-17T10:00:00.000Z';

function run(...commands: Array<[SessionCommand, typeof user | typeof runner]>): SessionEvent[] {
  const events: SessionEvent[] = [];
  for (const [c, actor] of commands) {
    const state = events.length ? reduceSession(events) : null;
    for (const e of decideSession(state, c, { now: at, actor })) events.push({ ...e, seq: events.length + 1 });
  }
  return events;
}

const create: [SessionCommand, typeof user] = [{ type: 'create', sessionId: 's1', model: 'opus' }, user];

describe('reduceSession', () => {
  it('starts with no folder, full access and the given model, idle', () => {
    const s = reduceSession(run(create));
    expect(s).toMatchObject({ id: 's1', title: 'New session', place: { kind: 'none' }, model: 'opus', access: 'full', status: 'idle', archived: false });
  });

  it('waits for the runner once a message is sent, and takes its first line as the title', () => {
    const s = reduceSession(run(create, [{ type: 'send', text: 'Fix DEMO-1\nwith care' }, user]));
    expect(s.status).toBe('waiting');
    expect(s.title).toBe('Fix DEMO-1');
    expect(s.pending.map(m => m.text)).toEqual(['Fix DEMO-1\nwith care']);
  });

  it('a message may carry files, or be files alone, named in the title when there is no text', () => {
    const shot = { id: 'up1', name: 'login error.png', kind: 'image' as const, size: 2048, mimeType: 'image/png' };
    const s = reduceSession(run(create, [{ type: 'send', text: '', files: [shot] }, user]));
    expect(s.pending).toEqual([{ seq: 2, text: '', files: [shot], at }]);
    expect(s.title).toBe('login error.png');
    const both = reduceSession(run(create, [{ type: 'send', text: 'What is wrong here?', files: [shot] }, user]));
    expect(both.pending[0]!.files).toEqual([shot]);
    expect(both.title).toBe('What is wrong here?');
    expect(() => run(create, [{ type: 'send', text: ' ', files: [] }, user])).toThrow(SessionError);
  });

  it('works through a turn and ends idle with spend and the provider session', () => {
    const events = run(create, [{ type: 'send', text: 'hi' }, user]);
    const upTo = events.at(-1)!.seq;
    const more = run(create, [{ type: 'send', text: 'hi' }, user],
      [{ type: 'startTurn', upToSeq: upTo }, runner],
      [{ type: 'record', items: [{ kind: 'text', text: 'Hello' }] }, runner],
      [{ type: 'endTurn', reason: 'completed', usd: 0.25, providerSessionId: 'claude-1' }, runner]);
    const s = reduceSession(more);
    expect(s).toMatchObject({ status: 'idle', runnerId: 'r1', providerSessionId: 'claude-1', usd: 0.25, turns: 1, pending: [] });
  });

  it('keeps a message sent during a turn for the next one', () => {
    const s = reduceSession(run(create, [{ type: 'send', text: 'one' }, user], [{ type: 'startTurn', upToSeq: 2 }, runner],
      [{ type: 'send', text: 'two' }, user], [{ type: 'endTurn', reason: 'completed', usd: null, providerSessionId: 'c' }, runner]));
    expect(s.status).toBe('waiting');
    expect(s.pending.map(m => m.text)).toEqual(['two']);
  });

  it('is stopping once a stop is asked during a turn', () => {
    const s = reduceSession(run(create, [{ type: 'send', text: 'one' }, user], [{ type: 'startTurn', upToSeq: 2 }, runner], [{ type: 'stop' }, user]));
    expect(s.status).toBe('stopping');
  });

  it('keeps a manual title over the first message', () => {
    const s = reduceSession(run(create, [{ type: 'rename', title: 'Invoices' }, user], [{ type: 'send', text: 'hi' }, user]));
    expect(s.title).toBe('Invoices');
  });
});

describe('Claude\'s own turns and agents (plan 66 fixes)', () => {
  const agent = (state: string, id = 'a1') => ({ kind: 'agent' as const, id, what: 'agent' as const, description: 'Map the API', state: state as 'running' });

  it('lets the runner open a turn of Claude\'s own when nothing waits, and keeps a waiting message for later', () => {
    const s = reduceSession(run(create, [{ type: 'startTurn', upToSeq: null }, runner], [{ type: 'send', text: 'is it done' }, user]));
    expect(s.status).toBe('working');
    expect(s.pending.map(m => m.text)).toEqual(['is it done']);
  });

  it('counts the agents still running, across turns', () => {
    const events = run(create, [{ type: 'send', text: 'map it' }, user], [{ type: 'startTurn', upToSeq: 2 }, runner],
      [{ type: 'record', items: [agent('running'), agent('running', 'a2')] }, runner],
      [{ type: 'endTurn', reason: 'completed', usd: 0.1, providerSessionId: 'c' }, runner]);
    expect(reduceSession(events)).toMatchObject({ status: 'idle', agentsRunning: 2 });
    const later = run(create, [{ type: 'send', text: 'map it' }, user], [{ type: 'startTurn', upToSeq: 2 }, runner],
      [{ type: 'record', items: [agent('running'), agent('running', 'a2')] }, runner],
      [{ type: 'endTurn', reason: 'completed', usd: 0.1, providerSessionId: 'c' }, runner],
      [{ type: 'startTurn', upToSeq: null }, runner], [{ type: 'record', items: [{ ...agent('completed'), summary: 'done' }] }, runner]);
    expect(reduceSession(later).agentsRunning).toBe(1);
  });

  it('stops counting agents when the conversation\'s process started again', () => {
    const s = reduceSession(run(create, [{ type: 'send', text: 'map it' }, user], [{ type: 'startTurn', upToSeq: 2 }, runner],
      [{ type: 'record', items: [agent('running')] }, runner], [{ type: 'endTurn', reason: 'completed', usd: 0, providerSessionId: 'c' }, runner],
      [{ type: 'send', text: 'more' }, user], [{ type: 'startTurn', upToSeq: 6, resumed: true }, runner]));
    expect(s.agentsRunning).toBe(0);
  });
});

const refused = (fn: () => unknown, code: string) => {
  try { fn(); } catch (e) { expect(e).toBeInstanceOf(SessionError); expect((e as SessionError).code).toBe(code); return; }
  throw new Error('not refused');
};

describe('decideSession', () => {

  it('sets where before the first message and refuses it after', () => {
    const before = run(create, [{ type: 'configure', place: { kind: 'repo', repoId: 'web' } }, user]);
    expect(reduceSession(before).place).toEqual({ kind: 'repo', repoId: 'web' });
    const after = run(create, [{ type: 'send', text: 'hi' }, user]);
    refused(() => decideSession(reduceSession(after), { type: 'configure', place: { kind: 'none' } }, { now: at, actor: user }), 'session_place_locked');
  });

  it('lets the model change at any time', () => {
    const s = reduceSession(run(create, [{ type: 'send', text: 'hi' }, user], [{ type: 'configure', model: 'sonnet' }, user]));
    expect(s.model).toBe('sonnet');
  });

  it('refuses a relative folder', () => {
    refused(() => decideSession(reduceSession(run(create)), { type: 'configure', place: { kind: 'folder', path: 'work/api' } }, { now: at, actor: user }), 'session_folder_relative');
  });

  it('accepts a Windows folder', () => {
    const s = reduceSession(run(create, [{ type: 'configure', place: { kind: 'folder', path: 'C:\\work\\api' } }, user]));
    expect(s.place).toEqual({ kind: 'folder', path: 'C:\\work\\api' });
  });

  it('refuses an empty message', () => {
    refused(() => decideSession(reduceSession(run(create)), { type: 'send', text: '  ' }, { now: at, actor: user }), 'session_empty_message');
  });

  it('refuses a second runner taking the same turn', () => {
    const s = reduceSession(run(create, [{ type: 'send', text: 'one' }, user], [{ type: 'startTurn', upToSeq: 2 }, runner]));
    refused(() => decideSession(s, { type: 'startTurn', upToSeq: 2 }, { now: at, actor: { kind: 'runner', id: 'r2' } }), 'session_busy');
  });

  it('refuses a turn when nothing waits', () => {
    refused(() => decideSession(reduceSession(run(create)), { type: 'startTurn', upToSeq: 1 }, { now: at, actor: runner }), 'session_nothing_waiting');
  });

  it('refuses a stop when nothing runs', () => {
    refused(() => decideSession(reduceSession(run(create)), { type: 'stop' }, { now: at, actor: user }), 'session_not_working');
  });

  it('cancels the waiting messages when stopped before the runner takes them', () => {
    const s = reduceSession(run(create, [{ type: 'send', text: 'one' }, user], [{ type: 'stop' }, user]));
    expect(s).toMatchObject({ status: 'idle', pending: [] });
  });

  it('refuses messages to an archived session', () => {
    const s = reduceSession(run(create, [{ type: 'archive' }, user]));
    expect(s.archived).toBe(true);
    refused(() => decideSession(s, { type: 'send', text: 'hi' }, { now: at, actor: user }), 'session_archived');
  });

  it('refuses runner events from a runner that does not hold the turn', () => {
    const s = reduceSession(run(create, [{ type: 'send', text: 'one' }, user], [{ type: 'startTurn', upToSeq: 2 }, runner]));
    refused(() => decideSession(s, { type: 'endTurn', reason: 'completed', usd: null, providerSessionId: 'c' }, { now: at, actor: { kind: 'runner', id: 'r2' } }), 'session_busy');
  });
});

describe('skills you untick and continuing a Claude session (board 39)', () => {
  it('keeps what was unticked, changes it at any time, and refuses a name it does not know the kind of', () => {
    const s = reduceSession(run(create, [{ type: 'send', text: 'hi' }, user],
      [{ type: 'configure', skillsOff: ['plugin:superpowers@claude-plugins-official', 'skill:graphify', 'claude-md'] }, user]));
    expect(s.skillsOff).toEqual(['plugin:superpowers@claude-plugins-official', 'skill:graphify', 'claude-md']);
    expect(reduceSession(run(create, [{ type: 'configure', skillsOff: [] }, user])).skillsOff).toEqual([]);
    refused(() => decideSession(s, { type: 'configure', skillsOff: ['graphify'] }, { now: at, actor: user }), 'session_skill_unknown');
  });

  it('continues a Claude session in its folder, on its runner, with its title, before the first message only', () => {
    const go: [SessionCommand, typeof user] = [{ type: 'continue', provider: 'claude', agentSessionId: 'c-9', path: '/work/app', runnerId: 'r1', title: 'Fix the export' }, user];
    const s = reduceSession(run(create, go));
    expect(s).toMatchObject({ place: { kind: 'folder', path: '/work/app' }, runnerId: 'r1', title: 'Fix the export', continues: { agentSessionId: 'c-9' } });
    expect(reduceSession(run(create, go, [{ type: 'send', text: 'go on' }, user])).title).toBe('Fix the export');
    refused(() => decideSession(reduceSession(run(create, [{ type: 'send', text: 'hi' }, user])), go[0], { now: at, actor: user }), 'session_place_locked');
    refused(() => decideSession(reduceSession(run(create)), { ...go[0], path: 'work/app' } as SessionCommand, { now: at, actor: user }), 'session_folder_relative');
  });

  it('takes the earlier conversation from the session\'s own runner only, once', () => {
    const go: [SessionCommand, typeof user] = [{ type: 'continue', provider: 'claude', agentSessionId: 'c-9', path: '/work/app', runnerId: 'r1', title: 'Fix' }, user];
    const history: SessionCommand = { type: 'importHistory', messages: [{ role: 'you', text: 'Why?', at: null }, { role: 'claude', text: 'Because.', at: null }], total: 2 };
    const events = run(create, go, [history, runner]);
    expect(events.at(-1)).toMatchObject({ type: 'history.imported', total: 2 });
    refused(() => decideSession(reduceSession(events), history, { now: at, actor: runner }), 'session_history_taken');
    refused(() => decideSession(reduceSession(run(create, go)), history, { now: at, actor: { kind: 'runner', id: 'r2' } }), 'session_busy');
    refused(() => decideSession(reduceSession(run(create)), history, { now: at, actor: runner }), 'session_not_continued');
  });
});

describe('the agent of a session (plan 73)', () => {
  it('is Claude unless said, changes before the first message, and starts on its own default model', () => {
    expect(reduceSession(run(create)).provider).toBe('claude');
    expect(reduceSession(run([{ type: 'create', sessionId: 's1', provider: 'codex', model: 'gpt-6.3-astra' }, user]))).toMatchObject({ provider: 'codex', model: 'gpt-6.3-astra' });
    expect(reduceSession(run(create, [{ type: 'configure', provider: 'codex' }, user]))).toMatchObject({ provider: 'codex', model: '' });
    expect(reduceSession(run(create, [{ type: 'configure', provider: 'codex', model: 'gpt-6-sol' }, user]))).toMatchObject({ provider: 'codex', model: 'gpt-6-sol' });
  });

  it('is fixed after the first message; its model still changes', () => {
    const s = reduceSession(run(create, [{ type: 'send', text: 'hi' }, user]));
    refused(() => decideSession(s, { type: 'configure', provider: 'codex' }, { now: at, actor: user }), 'session_agent_locked');
    expect(reduceSession(run(create, [{ type: 'send', text: 'hi' }, user], [{ type: 'configure', provider: 'claude', model: 'sonnet' }, user])).model).toBe('sonnet');
    const continued = reduceSession(run(create, [{ type: 'continue', provider: 'codex', agentSessionId: 'x', path: '/work/app', runnerId: 'r1', title: 'T' }, user]));
    expect(continued.provider).toBe('codex');
    refused(() => decideSession(continued, { type: 'configure', provider: 'claude' }, { now: at, actor: user }), 'session_agent_locked');
  });
});
