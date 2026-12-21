import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopError, desktopState, openDesktop, setAtSignIn, defaultAtSignIn, takeDesktopRequests, type DesktopHost } from '../src/desktop.js';

let root: string;
let spawned: Array<{ command: string; args: string[]; env: Record<string, string> }>;
let open: boolean;

function host(over: Partial<DesktopHost> = {}): DesktopHost {
  return {
    platform: 'darwin', home: join(root, 'rn'), appDir: join(root, 'apps', 'desktop'), electron: join(root, 'Electron'),
    launchAgents: join(root, 'LaunchAgents'), env: { HOME: root, PATH: '/usr/bin', RUNNER_TOKEN: 'secret', AZURE_DEVOPS_TOKEN: 'secret' },
    isOpen: () => open, spawn: (command, args, env) => { spawned.push({ command, args, env }); },
    ...over,
  };
}

const plist = () => join(root, 'LaunchAgents', 'dev.runner-next.desktop.plist');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'desktop-'));
  mkdirSync(join(root, 'apps', 'desktop', 'dist'), { recursive: true });
  writeFileSync(join(root, 'apps', 'desktop', 'dist', 'main.js'), '');
  spawned = [];
  open = false;
});

describe('the desktop app, seen from the runner (board 42)', () => {
  it('is reported on macOS and Windows when the app is built here, and not otherwise', () => {
    expect(desktopState(host())).toEqual({ open: false, atSignIn: false });
    open = true;
    expect(desktopState(host())).toEqual({ open: true, atSignIn: false });
    expect(desktopState(host({ platform: 'win32' }))).toEqual({ open: true, atSignIn: null });
    expect(desktopState(host({ platform: 'linux' }))).toBeNull();
    expect(desktopState(host({ electron: null }))).toBeNull();
    expect(desktopState(host({ appDir: join(root, 'nowhere') }))).toBeNull();
  });

  it('opens Electron with the app folder and a plain environment, and not a second time', () => {
    openDesktop(host());
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command).toBe(join(root, 'Electron'));
    expect(spawned[0]!.args).toEqual([join(root, 'apps', 'desktop')]);
    expect(spawned[0]!.env).toEqual({ HOME: root, PATH: '/usr/bin' });
    open = true;
    openDesktop(host());
    expect(spawned).toHaveLength(1);
  });

  it('refuses where the app cannot run', () => {
    expect(() => openDesktop(host({ platform: 'linux' }))).toThrow(DesktopError);
    try { openDesktop(host({ electron: null })); } catch (e) { expect((e as DesktopError).code).toBe('desktop_not_here'); }
  });

  it('opens at sign-in through a LaunchAgent, and remembers being switched off', () => {
    setAtSignIn(host(), true);
    const text = readFileSync(plist(), 'utf8');
    expect(text).toContain('<string>dev.runner-next.desktop</string>');
    expect(text).toContain(`<string>${join(root, 'Electron')}</string>`);
    expect(text).toContain(`<string>${join(root, 'apps', 'desktop')}</string>`);
    expect(text).toContain('<key>RunAtLoad</key><true/>');
    expect(desktopState(host())).toEqual({ open: false, atSignIn: true });

    setAtSignIn(host(), false);
    expect(existsSync(plist())).toBe(false);
    open = true;
    defaultAtSignIn(host());
    expect(existsSync(plist())).toBe(false);
  });

  it('is on by default the first time the app is seen open on macOS', () => {
    defaultAtSignIn(host());
    expect(existsSync(plist())).toBe(false);
    open = true;
    defaultAtSignIn(host());
    expect(existsSync(plist())).toBe(true);
    defaultAtSignIn(host({ platform: 'win32', launchAgents: join(root, 'other') }));
    expect(existsSync(join(root, 'other'))).toBe(false);
  });

  it('has no sign-in switch on Windows', () => {
    try { setAtSignIn(host({ platform: 'win32' }), true); expect.unreachable(); } catch (e) { expect((e as DesktopError).code).toBe('desktop_at_sign_in_unsupported'); }
  });

  it('escapes a path for the plist', () => {
    setAtSignIn(host({ appDir: join(root, 'apps', 'desktop'), electron: join(root, 'R&D <x>', 'Electron') }), true);
    expect(readFileSync(plist(), 'utf8')).toContain('R&amp;D &lt;x&gt;');
  });
});

describe('requests from the board', () => {
  it('opens the app or switches sign-in as asked, and answers each, with the code of a refusal', async () => {
    const answers: Array<[string, unknown]> = [];
    const client = {
      desktopRequests: async () => [{ id: 'r1', kind: 'open' as const }, { id: 'r2', kind: 'atSignIn' as const, on: true }],
      answerDesktopRequest: async (id: string, body: unknown) => { answers.push([id, body]); },
    };
    await takeDesktopRequests({ client, host: host(), log: () => {} });
    expect(spawned).toHaveLength(1);
    expect(existsSync(plist())).toBe(true);
    expect(answers).toEqual([['r1', { ok: true }], ['r2', { ok: true }]]);

    answers.length = 0;
    await takeDesktopRequests({ client, host: host({ platform: 'win32' }), log: () => {} });
    expect(answers[1]).toEqual(['r2', { ok: false, code: 'desktop_at_sign_in_unsupported', error: expect.any(String) }]);
  });
});
