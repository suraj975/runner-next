import { useEffect, useRef, useState, type ReactNode } from 'react';

const STEP = 10;

/**
 * Shows the first ten items and a button for the next ten. The button presses itself when it scrolls into view;
 * `mustShow` is how many from the top are shown whatever the count (the open job at the side of a job page).
 */
export function Paged<T>({ items, mustShow = 0, children }: { items: T[]; mustShow?: number; children: (shown: T[]) => ReactNode }) {
  const [asked, setAsked] = useState(STEP);
  const count = Math.max(asked, mustShow);
  const left = items.length - count;
  const button = useRef<HTMLButtonElement>(null);
  const more = () => setAsked(count + STEP);

  // Watched again after every step: an observer reports only a change, and the button can still be in view.
  useEffect(() => {
    if (left <= 0 || !button.current || typeof IntersectionObserver !== 'function') return;
    const seen = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) more(); });
    seen.observe(button.current);
    return () => seen.disconnect();
  }, [count, left > 0]);

  return (
    <>
      {children(left > 0 ? items.slice(0, count) : items)}
      {left > 0 && (
        <button ref={button} type="button" onClick={more}
          className="mt-2 h-8 w-full rounded-lg border border-dashed border-ink-300 text-xs text-ink-500 hover:border-ink-400 hover:text-ink-900">
          Show {Math.min(STEP, left)} more ({left} left)
        </button>
      )}
    </>
  );
}
