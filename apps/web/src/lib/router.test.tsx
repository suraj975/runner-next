// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { boardPath, newJobPath, parseRoute, replace } from './router';

describe('parseRoute', () => {
  it('a sign-in link carries its code', () => {
    expect(parseRoute('#/sign-in?code=rn_c_abc-1')).toEqual({ page: 'signIn', code: 'rn_c_abc-1' });
  });

  it('the board carries the search and the new-job page carries the ticket', () => {
    expect(parseRoute('#/?q=4432')).toEqual({ page: 'board', q: '4432' });
    expect(parseRoute('#/new?ticket=SHOP-4502')).toEqual({ page: 'new', ticket: 'SHOP-4502' });
    expect(parseRoute('')).toEqual({ page: 'board', q: '' });
    expect(parseRoute('#/')).toEqual({ page: 'board', q: '' });
    expect(parseRoute('#/new')).toEqual({ page: 'new', ticket: '' });
  });

  it('Sessions and one session have their own links (plan 66)', () => {
    expect(parseRoute('#/sessions')).toEqual({ page: 'sessions', id: null });
    expect(parseRoute('#/sessions/a%2Fb')).toEqual({ page: 'sessions', id: 'a/b' });
    expect(parseRoute('#/sessions/s1?file=flow.html')).toEqual({ page: 'sessions', id: 's1', file: 'flow.html' });
  });

  it('the other pages parse as before', () => {
    expect(parseRoute('#/jobs/a%20b')).toEqual({ page: 'job', id: 'a b' });
    expect(parseRoute('#/nowhere')).toEqual({ page: 'board', q: '' });
  });

  it('Settings has sections with their own links, and the pages they replaced open them (plan 74)', () => {
    expect(parseRoute('#/settings')).toEqual({ page: 'settings', section: null });
    expect(parseRoute('#/settings/code-host')).toEqual({ page: 'settings', section: 'code-host' });
    expect(parseRoute('#/settings/nowhere')).toEqual({ page: 'settings', section: null });
    expect(['repos', 'skills', 'lessons', 'mcp-servers', 'runners'].map(p => parseRoute(`#/${p}`))).toEqual(
      ['projects', 'skills', 'lessons', 'connectors', 'computer'].map(section => ({ page: 'settings', section })));
  });

  it('the dashboard has a link for each tab (plan 81)', () => {
    expect(parseRoute('#/dashboard')).toEqual({ page: 'dashboard', tab: 'overview' });
    expect(parseRoute('#/dashboard/browser')).toEqual({ page: 'dashboard', tab: 'browser' });
    expect(parseRoute('#/dashboard/nowhere')).toEqual({ page: 'dashboard', tab: 'overview' });
  });

  it('a job key and a changed file of a job have their own links (plan 51)', () => {
    expect(parseRoute('#/key/MANUAL-60')).toEqual({ page: 'key', key: 'MANUAL-60' });
    expect(parseRoute('#/jobs/j1?file=src%2Fa.ts')).toEqual({ page: 'job', id: 'j1', file: 'src/a.ts' });
  });

  it('an encoded query survives a round trip', () => {
    for (const q of ['shop 4432', 'runner/shop-4432', 'a+b & c=d?#%', 'trailing ', 'تقرير']) {
      expect(parseRoute(`#${boardPath(q)}`), q).toEqual({ page: 'board', q });
    }
    expect(boardPath('')).toBe('/');
    expect(boardPath('shop 4432')).toBe('/?q=shop%204432');
    expect(parseRoute(`#${newJobPath('AB 1')}`)).toEqual({ page: 'new', ticket: 'AB 1' });
  });
});

describe('replace', () => {
  it('changes the address without a new history entry and tells the listeners', () => {
    window.location.hash = '#/';
    const entries = window.history.length;
    let heard = 0;
    const on = () => { heard++; };
    window.addEventListener('hashchange', on);
    replace(boardPath('shop 4432'));
    window.removeEventListener('hashchange', on);
    expect(window.location.hash).toBe('#/?q=shop%204432');
    expect(parseRoute(window.location.hash)).toEqual({ page: 'board', q: 'shop 4432' });
    expect(window.history.length).toBe(entries);
    expect(heard).toBe(1);
  });
});
