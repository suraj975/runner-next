import { describe, it, expect } from 'vitest';
import { Tabs } from '../src/tabs.js';

const ids = () => { let n = 0; return () => `t${++n}`; };

describe('the app browser\'s tabs (plan 53)', () => {
  it('a new tab is in front, named by its page once it has a title', () => {
    const tabs = new Tabs(ids());
    const a = tabs.open({ url: 'https://uat-admin.example.ae/' });
    const b = tabs.open({ url: 'http://localhost:5055/' });
    expect(tabs.state()).toEqual({ active: b.id, tabs: [
      { id: 't1', label: 'uat-admin.example.ae', url: 'https://uat-admin.example.ae/', agent: false, done: false },
      { id: 't2', label: 'localhost:5055', url: 'http://localhost:5055/', agent: false, done: false },
    ] });
    tabs.update(a.id, { title: 'UAT admin', url: 'https://uat-admin.example.ae/home' });
    expect(tabs.state().tabs[0]).toMatchObject({ label: 'UAT admin', url: 'https://uat-admin.example.ae/home' });
  });

  it('an agent\'s tab keeps the session\'s name whatever page it shows, and is marked done when the session ends', () => {
    const tabs = new Tabs(ids());
    const t = tabs.open({ url: 'http://127.0.0.1:4777/waiting/m-42', agent: 'ABC-1 · UI check' });
    tabs.update(t.id, { title: 'Credit Balance Requests', url: 'http://localhost:5055/requests' });
    expect(tabs.state().tabs[0]).toEqual({ id: 't1', label: 'ABC-1 · UI check', url: 'http://localhost:5055/requests', agent: true, done: false });
    expect(tabs.markDone(t.id)).toBe(true);
    expect(tabs.state().tabs[0]).toMatchObject({ agent: true, done: true });
    expect(tabs.markDone('nope')).toBe(false);
  });

  // Every check of a job left its finished tab behind; three checks of one job were three tabs.
  it('names the finished tabs of a session, which its next run replaces; a running one and another session\'s stay', () => {
    const tabs = new Tabs(ids());
    const first = tabs.open({ url: 'http://127.0.0.1:4777/waiting/m-1', agent: 'ABC-1 · UI check' });
    const question = tabs.open({ url: 'http://127.0.0.1:4777/waiting/m-2', agent: 'ABC-1 · question' });
    const other = tabs.open({ url: 'http://127.0.0.1:4777/waiting/m-3', agent: 'ABC-2 · UI check' });
    tabs.open({ url: 'https://uat-admin.example.ae/' });
    expect(tabs.finished('ABC-1 · UI check')).toEqual([]);
    for (const t of [first, question, other]) tabs.markDone(t.id);
    const running = tabs.open({ url: 'http://127.0.0.1:4777/waiting/m-4', agent: 'ABC-1 · UI check' });
    expect(tabs.finished('ABC-1 · UI check')).toEqual([first.id]);
    expect(tabs.finished('ABC-1 · UI check')).not.toContain(running.id);
    expect(tabs.finished('uat-admin.example.ae')).toEqual([]);
  });

  it('an agent\'s tab opens behind the tab the operator is using, and in front only when there is no other', () => {
    const tabs = new Tabs(ids());
    const agentFirst = tabs.open({ url: 'http://127.0.0.1:4777/waiting/m-1', agent: 'ABC-1 · UI check' });
    expect(tabs.state().active).toBe(agentFirst.id);
    const mine = tabs.open({ url: 'https://uat-admin.example.ae/' });
    expect(tabs.state().active).toBe(mine.id);
    tabs.open({ url: 'http://127.0.0.1:4777/waiting/m-2', agent: 'ABC-2 · question' });
    expect(tabs.state().active).toBe(mine.id);
    expect(tabs.state().tabs.map(t => t.id)).toEqual(['t1', 't2', 't3']);
  });

  it('selecting brings a tab to the front; closing the front tab shows its neighbour; closing the last leaves none', () => {
    const tabs = new Tabs(ids());
    const [a, b, c] = ['https://a.example/', 'https://b.example/', 'https://c.example/'].map(url => tabs.open({ url }));
    tabs.select(a!.id);
    expect(tabs.state().active).toBe('t1');
    tabs.select('nope');
    expect(tabs.state().active).toBe('t1');
    tabs.close(a!.id);
    expect(tabs.state().active).toBe('t2');
    tabs.close(c!.id);
    expect(tabs.state()).toMatchObject({ active: 't2', tabs: [{ id: 't2' }] });
    tabs.close(b!.id);
    expect(tabs.state()).toEqual({ active: null, tabs: [] });
  });
});
