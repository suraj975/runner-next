import { useCallback, useEffect, useRef } from 'react';

const FADE = 24;

/**
 * For a sideways-scrolling list with the `fade-x` class: fades an edge only while content is hidden behind it, so the
 * list shows it scrolls without a scrollbar (dembrandt scroll-areas). Returns a callback ref.
 */
export function useScrollFade<T extends HTMLElement>(): (el: T | null) => void {
  const cleanup = useRef<() => void>(() => {});
  useEffect(() => () => cleanup.current(), []);
  return useCallback((el: T | null) => {
    cleanup.current();
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      el.style.setProperty('--fade-l', el.scrollLeft > 1 ? `${FADE}px` : '0px');
      el.style.setProperty('--fade-r', el.scrollLeft < max - 1 ? `${FADE}px` : '0px');
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(el);
    cleanup.current = () => { el.removeEventListener('scroll', update); observer?.disconnect(); };
  }, []);
}
