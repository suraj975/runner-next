import { useEffect, useRef } from 'react';
import { markParts } from '../lib/search';

export const typing = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.closest('.xterm') !== null;
};

/** The text with the parts the query matched marked. */
export function Marked({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;
  return <>{markParts(text, query).map((p, i) => p.match ? <mark key={i} className="rounded-[3px] bg-amber-100 px-0.5 text-ink-900">{p.text}</mark> : p.text)}</>;
}

/**
 * The jobs search: filters as the operator types. `/` moves focus into it unless a field has it, Esc clears it and
 * leaves it, Enter is the caller's (it opens the job when one is left).
 */
export function SearchBox({ value, onChange, count, total, onEnter, placeholder = 'Search jobs', className = '' }: {
  value: string; onChange: (value: string) => void; count: number; total: number; onEnter?: () => void; placeholder?: string; className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const searching = value.trim() !== '';

  return (
    <div className={`flex items-center gap-2 rounded-lg border border-ink-300 bg-white px-2.5 text-ink-500 transition-colors hover:border-ink-400 focus-within:border-brand focus-within:text-brand-text focus-within:ring-2 focus-within:ring-brand-soft ${className}`}>
      <svg viewBox="0 0 24 24" className="size-[15px] shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
      <input ref={input} type="search" aria-label="Search jobs" autoComplete="off" spellCheck={false} placeholder={placeholder} value={value}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') { onChange(''); e.currentTarget.blur(); }
          if (e.key === 'Enter') onEnter?.();
        }}
        className="peer min-w-0 flex-1 self-stretch bg-transparent text-base text-ink-900 outline-none placeholder:text-ink-500 md:text-[13px] [&::-webkit-search-cancel-button]:hidden" />
      {searching ? (
        <>
          <span className="shrink-0 text-xs whitespace-nowrap text-ink-500" aria-live="polite">{count} of {total}</span>
          <button type="button" aria-label="Clear" onClick={() => { onChange(''); input.current?.focus(); }}
            className="flex size-[18px] shrink-0 items-center justify-center rounded-full bg-ink-100 text-ink-500 hover:bg-ink-200 hover:text-ink-900">
            <svg viewBox="0 0 16 16" className="size-2.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </>
      ) : (
        <kbd aria-hidden className="hidden shrink-0 rounded border border-ink-200 px-1.5 font-mono text-[11px] text-ink-500 peer-focus:hidden md:block">/</kbd>
      )}
    </div>
  );
}
