import { act } from '@testing-library/react';

/** A stand-in for the browser's SpeechRecognition that tests drive by hand. */
export class FakeRecognition {
  static instances: FakeRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = '';
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  aborted = false;
  constructor() { FakeRecognition.instances.push(this); }
  start() { this.started = true; }
  stop() { this.stopped = true; this.onend?.(); }
  abort() { this.aborted = true; this.onend?.(); }

  /** Delivers results as the browser does: `final` chunks are settled, `interim` is still being recognised. */
  hear({ final = [], interim = '' }: { final?: string[]; interim?: string }) {
    const results = [
      ...final.map(t => Object.assign([{ transcript: t, confidence: 1 }], { isFinal: true })),
      ...(interim ? [Object.assign([{ transcript: interim, confidence: 1 }], { isFinal: false })] : []),
    ];
    act(() => this.onresult?.({ resultIndex: 0, results }));
  }

  fail(error: string) {
    act(() => { this.onerror?.({ error }); this.onend?.(); });
  }

  static get last(): FakeRecognition { return FakeRecognition.instances[FakeRecognition.instances.length - 1]!; }
}

type SpeechWindow = { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };

/** Installs the fake (as webkitSpeechRecognition, as Chrome and Safari name it) in a secure context. */
export function installFakeSpeech({ secure = true, api = true }: { secure?: boolean; api?: boolean } = {}) {
  FakeRecognition.instances = [];
  const w = window as unknown as SpeechWindow;
  delete w.SpeechRecognition;
  if (api) w.webkitSpeechRecognition = FakeRecognition; else delete w.webkitSpeechRecognition;
  Object.defineProperty(window, 'isSecureContext', { value: secure, configurable: true });
}
