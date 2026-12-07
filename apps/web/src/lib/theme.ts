import { useSyncExternalStore } from 'react';

export type ThemePref = 'system' | 'light' | 'dark';

const KEY = 'runner-next.theme';
const ORDER: ThemePref[] = ['system', 'light', 'dark'];

export const resolveTheme = (pref: ThemePref, systemDark: boolean): 'light' | 'dark' =>
  pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;

export const nextTheme = (pref: ThemePref): ThemePref => ORDER[(ORDER.indexOf(pref) + 1) % ORDER.length]!;

function load(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

// One choice for the whole page, so the account menu and the phone's drawer always agree.
let current: ThemePref = load();
const listeners = new Set<() => void>();
const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const apply = () => { document.documentElement.dataset.theme = resolveTheme(current, media?.matches ?? false); };
media?.addEventListener('change', apply);

function setTheme(pref: ThemePref): void {
  current = pref;
  try { localStorage.setItem(KEY, pref); } catch { /* storage blocked: the choice lasts this visit */ }
  apply();
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The operator's theme choice, kept in this browser, applied as data-theme on <html> (index.html sets it before first paint). */
export function useTheme(): [ThemePref, (p: ThemePref) => void] {
  return [useSyncExternalStore(subscribe, () => current), setTheme];
}
