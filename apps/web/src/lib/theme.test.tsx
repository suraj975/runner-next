// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { COLOR_THEMES, colorTheme, nextTheme, resolveTheme } from './theme';

describe('theme', () => {
  it('follows the system unless the operator picked light or dark', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('the switch cycles system, light, dark', () => {
    expect(nextTheme('system')).toBe('light');
    expect(nextTheme('light')).toBe('dark');
    expect(nextTheme('dark')).toBe('system');
  });
});

describe('the shared theme choice', () => {
  it('one change reaches every place that shows it', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useTheme } = await import('./theme');
    const a = renderHook(() => useTheme());
    const b = renderHook(() => useTheme());
    act(() => a.result.current[1]('dark'));
    expect(b.result.current[0]).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    act(() => b.result.current[1]('system'));
    expect(a.result.current[0]).toBe('system');
  });
});

describe('the colour choice (plan 70)', () => {
  const css = readFileSync(join(import.meta.dirname, '../index.css'), 'utf8');
  const tokens = (selector: string): Record<string, string> => {
    const start = css.indexOf(`${selector} {`);
    if (start < 0) return {};
    return Object.fromEntries([...css.slice(start, css.indexOf('\n}', start)).matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6})/g)].map(m => [m[1]!, m[2]!]));
  };
  const base = tokens('@theme');
  const dark = { ...base, ...tokens(':root[data-theme="dark"]') };
  const own = (id: string, mode: string) => tokens(`:root[data-color="${id}"][data-theme="${mode}"]`);
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };

  it('there are six, Slate first; every other one gives the same tokens in light and in dark', () => {
    expect(COLOR_THEMES.map(c => c.id)).toEqual(['slate', 'graphite', 'midnight', 'lagoon', 'plum', 'sand']);
    const names = Object.keys(own('graphite', 'light')).sort();
    expect(names).toEqual(expect.arrayContaining(['white', 'ink-50', 'ink-900', 'brand', 'on-brand', 'brand-text', 'blue-50', 'blue-200', 'blue-500', 'blue-700', 'blue-800']));
    for (const { id } of COLOR_THEMES.slice(1)) {
      for (const mode of ['light', 'dark']) expect(Object.keys(own(id, mode)).sort(), `${id} ${mode}`).toEqual(names);
    }
  });

  it.each(COLOR_THEMES.flatMap(c => ['light', 'dark'].map(mode => [c.id, mode] as const)))('%s in %s: text, buttons and links pass 4.5:1', (id, mode) => {
    // Slate in light takes white and blue-800 from Tailwind.
    const t = { ...(mode === 'dark' ? dark : { ...base, white: '#ffffff', 'blue-800': '#193cb8' }), ...own(id, mode) } as Record<string, string>;
    const pairs: Array<[string, string]> = [
      ['ink-900', 'ink-50'], ['ink-900', 'white'], ['ink-500', 'ink-50'], ['ink-500', 'white'], ['ink-500', 'ink-100'], ['ink-600', 'ink-100'],
      ['on-brand', 'brand'], ['on-brand', 'brand-hover'], ['brand-text', 'white'], ['blue-700', 'white'], ['blue-700', 'ink-50'], ['blue-700', 'blue-50'], ['blue-800', 'blue-50'],
      ['emerald-700', 'white'], ['rose-700', 'white'], ['amber-700', 'white'],
    ];
    const low = pairs.map(([a, b]) => [`${a} on ${b}`, contrast(t[a]!, t[b]!)] as const).filter(([, c]) => !(c >= 4.5));
    expect(low).toEqual([]);
  });

  it('a swatch shows the colours the theme has', () => {
    for (const c of COLOR_THEMES) {
      const t = { ...base, ...own(c.id, 'light') };
      expect(c.swatch, c.id).toEqual([t['ink-200'], t.brand]);
    }
  });

  it('a choice reaches the page and storage and leaves light or dark alone; an unknown saved value is Slate', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useColorTheme, useTheme } = await import('./theme');
    const mode = renderHook(() => useTheme());
    act(() => mode.result.current[1]('dark'));
    const a = renderHook(() => useColorTheme());
    const b = renderHook(() => useColorTheme());
    act(() => a.result.current[1]('plum'));
    expect(b.result.current[0]).toBe('plum');
    expect(document.documentElement.dataset).toMatchObject({ color: 'plum', theme: 'dark' });
    expect(localStorage.getItem('runner-next.color')).toBe('plum');
    expect(colorTheme('plum')).toBe('plum');
    expect(colorTheme('neon')).toBe('slate');
    expect(colorTheme(null)).toBe('slate');
  });

  it('index.html sets the saved colour before the first paint', () => {
    expect(readFileSync(join(import.meta.dirname, '../../index.html'), 'utf8')).toMatch(/dataset\.color = localStorage\.getItem\('runner-next\.color'\)/);
  });
});
