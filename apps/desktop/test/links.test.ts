import { describe, it, expect } from 'vitest';
import { addressFor, claimsLinks, closeHides, jobRoute, linkFromArgv, linkTarget, parseJobLink, restartsAppBrowser, staysWithoutWindows } from '../src/links.js';

describe('links in the desktop app (plan 53)', () => {
  it('a runner-next://job/<id> link names a job', () => {
    expect(parseJobLink('runner-next://job/f8c41e0a-8f2a-4e4e-9039-00fd2df56b52')).toBe('f8c41e0a-8f2a-4e4e-9039-00fd2df56b52');
    expect(parseJobLink('runner-next://job/f8c41e0a/')).toBe('f8c41e0a');
    expect(jobRoute('http://127.0.0.1:5173', 'f8c41e0a')).toBe('http://127.0.0.1:5173/#/jobs/f8c41e0a');
  });

  it('anything else is refused: another scheme, another page, an id with a path or script in it', () => {
    for (const bad of ['https://job/abc', 'runner-next://settings/abc', 'runner-next://job/', 'runner-next://job/a/b', 'runner-next://job/a%2Fb', 'runner-next://job/<script>', 'runner-next://job/a?x=1#/repos', 'not a url']) {
      expect(parseJobLink(bad)).toBeNull();
    }
  });

  it('closing the last window keeps the app where it has a place to stay: the Dock on macOS, a tray elsewhere', () => {
    expect(staysWithoutWindows('darwin', false)).toBe(true);
    expect(staysWithoutWindows('win32', true)).toBe(true);
    expect(staysWithoutWindows('linux', true)).toBe(true);
    expect(staysWithoutWindows('linux', false)).toBe(false);
  });

  it('closing the board\'s window hides it where the app stays, so its notifications still arrive (plan 75)', () => {
    const board = { platform: 'darwin' as const, hasTray: true, quitting: false, showsBoard: true };
    expect(closeHides(board)).toBe(true);
    expect(closeHides({ ...board, platform: 'win32' })).toBe(true);
    expect(closeHides({ ...board, platform: 'linux', hasTray: false })).toBe(false);
    expect(closeHides({ ...board, quitting: true })).toBe(false);
    // The start page is made afresh when the window opens again, so it knows whether Runner Next runs by then.
    expect(closeHides({ ...board, showsBoard: false })).toBe(false);
  });

  it('only an installed app claims runner-next:// links: run from the repository, a Mac cannot tell one Electron from another', () => {
    expect(claimsLinks('darwin', true)).toBe(true);
    expect(claimsLinks('linux', true)).toBe(true);
    expect(claimsLinks('win32', true)).toBe(true);
    expect(claimsLinks('darwin', false)).toBe(false);
    expect(claimsLinks('linux', false)).toBe(false);
    // Windows records the whole command line, so the link finds this app from the repository too.
    expect(claimsLinks('win32', false)).toBe(true);
  });

  it('finds the link among the arguments a second launch was given (Windows and Linux)', () => {
    expect(linkFromArgv(['electron.exe', '.', '--flag', 'runner-next://job/abc'])).toBe('runner-next://job/abc');
    expect(linkFromArgv(['electron', '.'])).toBeNull();
  });

  it('the board stays in the window, other sites open in the default browser, and nothing else opens at all', () => {
    const web = 'http://127.0.0.1:5173';
    expect(linkTarget('http://127.0.0.1:5173/#/jobs/abc', web)).toBe('inside');
    expect(linkTarget('https://dev.azure.com/org/_git/repo/pullrequest/1', web)).toBe('outside');
    expect(linkTarget('http://localhost:5055/', web)).toBe('outside');
    expect(linkTarget('mailto:someone@example.com', web)).toBe('outside');
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'smb://host/share', 'not a url']) expect(linkTarget(bad, web)).toBe('refuse');
  });

  it('what is typed in the app browser\'s address bar becomes a web address: https unless it is this machine', () => {
    expect(addressFor('https://uat-admin.example.ae/x')).toBe('https://uat-admin.example.ae/x');
    expect(addressFor(' uat-admin.example.ae/settings ')).toBe('https://uat-admin.example.ae/settings');
    expect(addressFor('localhost:5055/en')).toBe('http://localhost:5055/en');
    expect(addressFor('127.0.0.1:5173')).toBe('http://127.0.0.1:5173/');
    for (const bad of ['', 'file:///etc/passwd', 'javascript:alert(1)', 'two words']) expect(addressFor(bad)).toBeNull();
  });

  // Killed outright, the app browser stayed down until someone pressed an App browser button; checks went to Chrome meanwhile.
  it('starts the app browser again when it stopped by itself after running a while, not when it never came up and not on quit', () => {
    expect(restartsAppBrowser(45_000, false)).toBe(true);
    expect(restartsAppBrowser(2_000, false)).toBe(false);
    expect(restartsAppBrowser(45_000, true)).toBe(false);
  });
});
