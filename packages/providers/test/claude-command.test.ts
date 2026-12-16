import { describe, expect, it } from 'vitest';
import { claudeCommand } from '../src/claude-command.js';

const only = (...paths: string[]) => (p: string) => paths.includes(p);

describe('the claude program for auth status', () => {
  it('is plain claude off Windows', () => {
    expect(claudeCommand({ PATH: '/usr/bin' }, 'darwin', () => true)).toBe('claude');
    expect(claudeCommand({ PATH: '/usr/bin' }, 'linux', () => true)).toBe('claude');
  });

  it('is a claude.exe on PATH on Windows', () => {
    const env = { Path: 'C:\\Windows;C:\\Users\\me\\.local\\bin' };
    expect(claudeCommand(env, 'win32', only('C:\\Users\\me\\.local\\bin\\claude.exe'))).toBe('C:\\Users\\me\\.local\\bin\\claude.exe');
  });

  it('is the claude.exe inside an npm install when PATH has only its claude.cmd', () => {
    const npm = 'C:\\Users\\me\\AppData\\Roaming\\npm';
    const exe = `${npm}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
    expect(claudeCommand({ Path: `C:\\Windows;"${npm}"` }, 'win32', only(`${npm}\\claude.cmd`, exe))).toBe(exe);
  });

  it('is claude.exe, so the failure names it, when none is found', () => {
    expect(claudeCommand({ Path: 'C:\\Windows' }, 'win32', () => false)).toBe('claude.exe');
    expect(claudeCommand({}, 'win32', () => false)).toBe('claude.exe');
  });
});
