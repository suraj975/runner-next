// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { Paged } from './Paged';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const items = (n: number) => Array.from({ length: n }, (_, i) => `item ${i + 1}`);
const list = (n: number, mustShow?: number) => render(
  <Paged items={items(n)} mustShow={mustShow}>{shown => <ul>{shown.map(t => <li key={t}>{t}</li>)}</ul>}</Paged>,
);

describe('Paged', () => {
  it('ten or fewer are all shown, with no button', () => {
    list(10);
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('more than ten shows ten and a button that says how many are left', () => {
    list(25);
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByRole('button', { name: 'Show 10 more (15 left)' })).toBeTruthy();
  });

  it('a press shows ten more, and the button goes when none are left', () => {
    list(25);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
    fireEvent.click(screen.getByRole('button', { name: 'Show 5 more (5 left)' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(25);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('scrolling the button into view shows ten more without a press', () => {
    let seen: (entries: Array<{ isIntersecting: boolean }>) => void = () => {};
    const observed: Element[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: typeof seen) { seen = cb; }
      observe(el: Element) { observed.push(el); }
      disconnect() {}
    });
    list(25);
    expect(observed.at(-1)).toBe(screen.getByRole('button'));
    act(() => seen([{ isIntersecting: false }]));
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    act(() => seen([{ isIntersecting: true }]));
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
  });

  it('an item that must be shown is shown, with the ones above it', () => {
    list(25, 15);
    expect(screen.getAllByRole('listitem')).toHaveLength(15);
    expect(screen.getByRole('button', { name: 'Show 10 more (10 left)' })).toBeTruthy();
  });
});
