// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { desktop, inAppWords } from './desktop';

const bridge = { openInAppBrowser: async () => true, pickFolder: async () => null, setWaiting: () => {}, show: () => {} };
afterEach(() => { delete (window as unknown as { runnerDesktop?: unknown }).runnerDesktop; });

describe('the desktop app\'s bridge (plan 53)', () => {
  it('is absent in a web browser, where the board\'s words stay exactly as written', () => {
    expect(desktop()).toBeNull();
    for (const text of ['Run and check in Chrome', 'Claude is checking this change in your Chrome', 'Chrome is not connected']) expect(inAppWords(text)).toBe(text);
  });

  it('inside the app, a check is said to run in the app browser, since that is where it runs', () => {
    (window as unknown as { runnerDesktop?: unknown }).runnerDesktop = bridge;
    expect(desktop()).toBe(bridge);
    const said: Array<[string, string]> = [
      ['Run and check in Chrome', 'Run and check in the app browser'],
      ['Check both in Chrome', 'Check both in the app browser'],
      ['Check it in your Chrome', 'Check it in the app browser'],
      ['Waiting for you · check it in your Chrome', 'Waiting for you · check it in the app browser'],
      ['Claude is checking this change in your Chrome', 'Claude is checking this change in the app browser'],
      ['The check in your Chrome starts by itself', 'The check in the app browser starts by itself'],
      ['Run the app and check it in your own Chrome; the job goes on when the check is recorded.', 'Run the app and check it in the app browser; the job goes on when the check is recorded.'],
      ['Starts a Claude session that tests each acceptance criterion in your own Chrome, using the Claude in Chrome extension and your Chrome profile. It cannot change code.',
        'Starts a Claude session that tests each acceptance criterion in the app browser, in a tab of its own, with the sign-ins you made there. It cannot change code.'],
      ['Claude is checking the running apps in your Chrome (Claude in Chrome extension) and also shows', 'Claude is checking the running apps in the app browser and also shows'],
      ['Chrome is not connected', 'The app browser is not open'],
      ['Open Chrome, click the Claude icon and sign in, then press Run and check in Chrome.', 'Open the app browser from the tray, then press Run and check in the app browser.'],
      ['Chrome needs a sign-in', 'The app browser needs a sign-in'],
      ['Sign in to the app in Chrome, then press Run and check in Chrome.', 'Sign in to the app in the app browser, then press Run and check in the app browser.'],
      ['Waiting for Chrome: one Chrome session runs at a time.', 'Waiting for the app browser: one session runs at a time.'],
      ['Chrome is looking. You can watch it in your Chrome.', 'Claude is looking. You can watch it in the app browser.'],
      ['Looked in Chrome at', 'Looked in the app browser at'],
      ['In my Chrome', 'In the app browser'],
      ['checked in my Chrome', 'checked in the app browser'],
      ['The app did not load', 'The app did not load'],
    ];
    for (const [written, shown] of said) expect(inAppWords(written)).toBe(shown);
  });
});
