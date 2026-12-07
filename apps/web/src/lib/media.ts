import { useEffect, useState } from 'react';

/** Whether a CSS media query matches now; `fallback` where matchMedia is missing (tests). */
export function useMedia(query: string, fallback = false): boolean {
  const get = () => typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : fallback;
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const m = window.matchMedia(query);
    const on = () => setMatches(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return matches;
}
