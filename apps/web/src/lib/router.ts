import { useEffect, useState } from 'react';
import { settingsSection, type SettingsSection } from './settings-sections';

export type Route =
  | { page: 'board'; q: string }
  | { page: 'job'; id: string; file?: string }
  | { page: 'sessions'; id: string | null; file?: string }
  | { page: 'key'; key: string }
  | { page: 'new'; ticket: string }
  | { page: 'settings'; section: SettingsSection | null }
  | { page: 'dashboard' }
  | { page: 'signIn'; code: string };

/** The pages Settings took over, so a saved link still opens the right place. */
const MOVED: Record<string, SettingsSection> = { '/repos': 'projects', '/skills': 'skills', '/lessons': 'lessons', '/mcp-servers': 'connectors', '/runners': 'computer' };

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
  if (MOVED[path]) return { page: 'settings', section: MOVED[path] };
  const settings = /^\/settings(?:\/([^/]+))?$/.exec(path);
  if (settings) return { page: 'settings', section: settingsSection(settings[1] ?? '') };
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
