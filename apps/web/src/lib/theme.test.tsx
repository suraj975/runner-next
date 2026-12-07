// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { nextTheme, resolveTheme } from './theme';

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
