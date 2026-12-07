import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

interface RecognitionResult { readonly isFinal: boolean; readonly [i: number]: { transcript: string } | undefined; }
interface RecognitionEvent { resultIndex: number; results: ArrayLike<RecognitionResult> }
interface Recognizer {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognizerClass = new () => Recognizer;

export const NO_SPEECH_API = 'This browser has no speech recognition; use Chrome, Edge or Safari';
export const NOT_SECURE = 'The microphone works only on localhost or HTTPS';
export const MIC_REFUSED = 'Microphone permission was refused';

function recognizerClass(): RecognizerClass | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognizerClass; webkitSpeechRecognition?: RecognizerClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export interface SpeechInput {
  supported: boolean;
  reason: string | null;
  listening: boolean;
  interim: string;
  start(): void;
  /** Lets the browser settle the words still being recognised; they still arrive as final text. */
  stop(): void;
  /** Stops at once and drops what is still being recognised. */
  abort(): void;
}

/** The browser's speech-to-text: `onFinal` gets each settled chunk, `interim` is what is still being recognised. */
export function useSpeechInput(onFinal: (text: string) => void): SpeechInput {
  const [refused, setRefused] = useState(false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const active = useRef<Recognizer | null>(null);
  const deliver = useRef(onFinal);
  deliver.current = onFinal;

  const Recognition = recognizerClass();
  const reason = !Recognition ? NO_SPEECH_API : !window.isSecureContext ? NOT_SECURE : refused ? MIC_REFUSED : null;

  useEffect(() => () => {
    const r = active.current;
    active.current = null;
    if (r) { r.onresult = null; r.onend = null; r.onerror = null; r.abort(); }
  }, []);

  const start = () => {
    if (reason || active.current || !Recognition) return;
    const r = new Recognition();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language;
    r.onresult = e => {
      let pending = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i]!;
        const text = result[0]?.transcript ?? '';
        if (result.isFinal) deliver.current(text);
        else pending += text;
      }
      setInterim(pending);
    };
    r.onerror = e => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') setRefused(true); };
    r.onend = () => {
      if (active.current === r) active.current = null;
      setListening(false);
      setInterim('');
    };
    active.current = r;
    r.start();
    setListening(true);
  };

  const end = (how: 'stop' | 'abort') => {
    const r = active.current;
    if (!r) return;
    active.current = null;
    if (how === 'abort') r.onresult = null;
    r[how]();
    setListening(false);
    setInterim('');
  };

  return { supported: reason === null, reason, listening, interim, start, stop: () => end('stop'), abort: () => end('abort') };
}

/** `spoken` put in at `at`, never over what is there, with a space on each side where words would otherwise touch. */
export function insertSpoken(value: string, at: number, spoken: string): { value: string; caret: number } {
  const text = spoken.trim();
  if (!text) return { value, caret: at };
  const before = value.slice(0, at);
  const after = value.slice(at);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^\s/.test(after) ? ' ' : '';
  return { value: before + lead + text + trail + after, caret: at + lead.length + text.length };
}

/** Speech typed into a text box at its cursor; the cursor follows the inserted words. */
export function useDictation(box: RefObject<HTMLTextAreaElement | null>, value: string, setValue: (v: string) => void): SpeechInput {
  const latest = useRef(value);
  latest.current = value;
  const caret = useRef<number | null>(null);
  const speech = useSpeechInput(spoken => {
    const current = latest.current;
    const at = Math.min(caret.current ?? box.current?.selectionEnd ?? current.length, current.length);
    const next = insertSpoken(current, at, spoken);
    // Several chunks can arrive before React renders; each builds on the one before.
    latest.current = next.value;
    caret.current = next.caret;
    setValue(next.value);
  });
  useLayoutEffect(() => {
    if (caret.current === null) return;
    box.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });
  return speech;
}
