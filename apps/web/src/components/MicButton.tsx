import { useEffect } from 'react';
import type { SpeechInput } from '../lib/speech';
import { Tooltip, TooltipContent, TooltipTrigger } from './shadcn/tooltip';

const micIcon = (
  <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);

/** Starts and stops voice input; red and pulsing while listening, Escape stops. Unavailable, it says why on hover. */
export function MicButton({ speech, disabled = false, className = '' }: { speech: SpeechInput; disabled?: boolean; className?: string }) {
  const { listening, supported, reason } = speech;

  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') speech.stop(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [listening, speech]);

  const look = listening
    ? 'bg-rose-600 text-white hover:bg-rose-700 animate-pulse motion-reduce:animate-none'
    : 'text-ink-500 hover:bg-ink-100 hover:text-ink-900';
  const button = (
    <button type="button" aria-label={listening ? 'Stop voice input' : 'Start voice input'} aria-pressed={listening}
      disabled={!supported || disabled} title={reason ?? undefined}
      onClick={() => (listening ? speech.stop() : speech.start())}
      className={`flex size-7 shrink-0 items-center justify-center rounded-full disabled:opacity-40 ${look} ${className}`}>
      {micIcon}
    </button>
  );
  if (!supported) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{listening ? 'Stop voice input (Esc)' : 'Voice input: speak, and the words go in at the cursor'}</TooltipContent>
    </Tooltip>
  );
}

/** What is still being recognised, greyed until it is final. */
export function HeardSoFar({ text, className = '' }: { text: string; className?: string }) {
  if (!text) return null;
  return <p aria-label="Heard so far" aria-live="polite" className={`text-xs italic text-ink-400 ${className}`}>{text}</p>;
}
