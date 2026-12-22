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

/** `swatch` is the colour's light border and action, as in index.css. */
export const COLOR_THEMES = [
  { id: 'slate', label: 'Slate', swatch: ['#e8e8ec', '#0d74ce'] },
  { id: 'graphite', label: 'Graphite', swatch: ['#e2e2e2', '#171717'] },
  { id: 'midnight', label: 'Midnight', swatch: ['#dbe1ef', '#4353c9'] },
  { id: 'lagoon', label: 'Lagoon', swatch: ['#d2e2e5', '#0b7285'] },
  { id: 'plum', label: 'Plum', swatch: ['#e6dbe9', '#8e3a9d'] },
  { id: 'sand', label: 'Sand', swatch: ['#e0dacc', '#23466f'] },
] as const;
export type ColorTheme = (typeof COLOR_THEMES)[number]['id'];

const COLOR_KEY = 'runner-next.color';

export const colorTheme = (saved: string | null): ColorTheme => COLOR_THEMES.find(c => c.id === saved)?.id ?? 'slate';

function loadColor(): ColorTheme {
  try { return colorTheme(localStorage.getItem(COLOR_KEY)); } catch { return 'slate'; }
}

// One choice for the whole page, so the account menu and the phone's drawer always agree.
let current: ThemePref = load();
let color: ColorTheme = loadColor();
const listeners = new Set<() => void>();
const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const apply = () => { Object.assign(document.documentElement.dataset, { theme: resolveTheme(current, media?.matches ?? false), color }); };
media?.addEventListener('change', apply);

function save(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage blocked: the choice lasts this visit */ }
  apply();
  for (const l of listeners) l();
}
const setTheme = (pref: ThemePref): void => { current = pref; save(KEY, pref); };
const setColor = (id: ColorTheme): void => { color = id; save(COLOR_KEY, id); };

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The operator's theme choice, kept in this browser, applied as data-theme on <html> (index.html sets it before first paint). */
export function useTheme(): [ThemePref, (p: ThemePref) => void] {
  return [useSyncExternalStore(subscribe, () => current), setTheme];
}

/** The colour beside it (plan 70), applied as data-color. */
export function useColorTheme(): [ColorTheme, (id: ColorTheme) => void] {
  return [useSyncExternalStore(subscribe, () => color), setColor];
}
