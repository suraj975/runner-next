import { useEffect, useState } from 'react';

export type Route =
  | { page: 'board'; q: string }
  | { page: 'job'; id: string; file?: string }
  | { page: 'sessions'; id: string | null; file?: string }
  | { page: 'key'; key: string }
  | { page: 'new'; ticket: string }
  | { page: 'repos' }
  | { page: 'skills' }
  | { page: 'lessons' }
  | { page: 'mcp' }
  | { page: 'runners' }
  | { page: 'settings' }
  | { page: 'dashboard' }
  | { page: 'signIn'; code: string };

export function parseRoute(hash: string): Route {
  const [path = '/', search = ''] = (hash.replace(/^#/, '') || '/').split('?');
  const param = (name: string) => new URLSearchParams(search).get(name) ?? '';
  const job = /^\/jobs\/([^/]+)$/.exec(path);
  if (job) return { page: 'job', id: decodeURIComponent(job[1]!), ...(param('file') ? { file: param('file') } : {}) };
  const session = /^\/sessions(?:\/([^/]+))?$/.exec(path);
  if (session) return { page: 'sessions', id: session[1] ? decodeURIComponent(session[1]) : null, ...(session[1] && param('file') ? { file: param('file') } : {}) };
  const key = /^\/key\/([^/]+)$/.exec(path);
  if (key) return { page: 'key', key: decodeURIComponent(key[1]!) };
  if (path === '/new') return { page: 'new', ticket: param('ticket') };
  if (path === '/repos') return { page: 'repos' };
  if (path === '/skills') return { page: 'skills' };
  if (path === '/lessons') return { page: 'lessons' };
  if (path === '/mcp-servers') return { page: 'mcp' };
  if (path === '/runners') return { page: 'runners' };
  if (path === '/settings') return { page: 'settings' };
  if (path === '/dashboard') return { page: 'dashboard' };
  if (path === '/sign-in') return { page: 'signIn', code: param('code') };
  return { page: 'board', q: param('q') };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const go = (path: string) => { window.location.hash = path; };

export const boardPath = (q: string) => q ? `/?q=${encodeURIComponent(q)}` : '/';
export const sessionPath = (id: string) => `/sessions/${encodeURIComponent(id)}`;
export const newJobPath = (ticket: string) => `/new?ticket=${encodeURIComponent(ticket)}`;

/** Changes the address without a new history entry, for a value that changes on every key press. */
export const replace = (path: string) => {
  window.history.replaceState(null, '', `#${path}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
};
