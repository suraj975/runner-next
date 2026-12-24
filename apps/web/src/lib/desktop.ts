/** What the desktop app adds to the board's window (plan 53); a web browser has none of it. */
export interface RunnerDesktop {
  /** Opens the address in the app browser, where the operator signs in and agents look. */
  openInAppBrowser(url: string): Promise<boolean>;
  /** The system's folder dialog; null when it was closed without a choice. */
  pickFolder(): Promise<string | null>;
  /** How many jobs wait for an operator, for the Dock badge and the tray. */
  setWaiting(count: number): void;
  /** Brings the app's window forward. */
  show(): void;
}

export const desktop = (): RunnerDesktop | null => typeof window === 'undefined' ? null : (window as unknown as { runnerDesktop?: RunnerDesktop }).runnerDesktop ?? null;

/** Longer phrases first: each is replaced before the shorter one inside it. */
const APP_WORDS: Array<[written: string, shown: string]> = [
  [', using the Claude in Chrome extension and your Chrome profile', ', in a tab of its own, with the sign-ins you made there'],
  [' (Claude in Chrome extension)', ''],
  ['Open Chrome, click the Claude icon and sign in', 'Open the app browser from the tray'],
  ['Chrome is not connected', 'The app browser is not open'],
  ['Chrome needs a sign-in', 'The app browser needs a sign-in'],
  ['one Chrome session', 'one session'],
  ['Chrome is looking', 'An agent is looking'],
  ['your own Chrome', 'the app browser'],
  ['your Chrome', 'the app browser'],
  ['my Chrome', 'the app browser'],
  ['Chrome', 'the app browser'],
];

/**
 * The board's words for a check name Chrome. Inside the desktop app the same check runs in the app's own browser, so
 * there, and only there, the words say so; a web browser shows every line exactly as it is written.
 */
export function inAppWords(text: string): string {
  return desktop() ? APP_WORDS.reduce((t, [written, shown]) => t.replaceAll(written, shown), text) : text;
}
