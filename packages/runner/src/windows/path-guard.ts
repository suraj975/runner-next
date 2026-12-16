import { homedir } from 'node:os';
import { win32 } from 'node:path';
import type { ToolDecision } from '@runner-next/providers';

/**
 * Path rules from plan 24, in front of the Windows sandbox. They read a command's text, so they stop a path that is
 * written down and nothing else: a script the agent runs, or a path built at run time, is left to the sandbox.
 */
export interface WindowsGuardConfig { worktree: string; tempDir: string; home: string; deniedPaths: string[] }

const DENIED_UNDER_HOME = [
  'AppData\\Roaming\\Microsoft\\UserSecrets', '.runner-next\\desktop.json', '.runner-next\\desktop',
  '.ssh', '.aws', '.azure', '.config\\gcloud', '.codex', '.claude', '.docker', '.kube', '.npmrc', '.git-credentials',
  'AppData\\Roaming\\gh', 'AppData\\Roaming\\Microsoft\\Credentials', 'AppData\\Local\\Microsoft\\Credentials',
];
const DENIED_UNDER_DATA = ['config', 'codex-home', 'secrets.json'];
/**
 * `npm start` puts these beside the runner's data folder: runner.json holds the runner's token, and `data` is the
 * control plane's database. MXC lets a command read any path not denied, so a nested shell could read them.
 */
const DENIED_BESIDE_DATA = ['runner.json', 'control-plane.json', 'running.json', 'desktop.json', 'desktop', 'data'];

export function windowsDeniedPaths(home: string, dataDir: string): string[] {
  return [
    ...DENIED_UNDER_HOME.map(p => win32.join(home, p)), ...DENIED_UNDER_DATA.map(p => win32.join(dataDir, p)),
    ...DENIED_BESIDE_DATA.map(p => win32.join(win32.dirname(dataDir), p)),
  ];
}

/** The guard's settings for a job, whose worktree is `<dataDir>/jobs/<id>/worktree`. */
export function guardConfigFor(worktree: string, home = homedir()): WindowsGuardConfig {
  const jobDir = win32.dirname(worktree);
  return { worktree, tempDir: win32.join(jobDir, 'tmp'), home, deniedPaths: windowsDeniedPaths(home, win32.dirname(win32.dirname(jobDir))) };
}

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep']);
const NULL_DEVICE = /^(\/dev\/null|nul)$/i;
const URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const CLIMBS = /(^|[\\/])\.\.([\\/]|$)/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** `/c`, `/i`, `/p:Name=value`, `/?`: one segment, so a switch of a Windows program, not a root path. */
const SWITCH = /^\/[A-Za-z?][\w?-]*(?::(.*))?$/s;

const deny = (reason: string): ToolDecision => ({ allow: false, reason });
const ALLOW: ToolDecision = { allow: true };

/** Commands of a line, each as its words; quotes group, a backslash is a path separator and never an escape. */
function commands(line: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let word = '';
  let quote: string | null = null;
  let quoted = false;
  const endWord = () => { if (word || quoted) words.push(word); word = ''; quoted = false; };
  const endCommand = () => { endWord(); if (words.length) out.push(words); words = []; };
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === '"' || ch === '\'') {
      quote = ch;
      quoted = true;
    } else if ('|&;\n'.includes(ch)) endCommand();
    else if (' \t<>()'.includes(ch)) endWord();
    else word += ch;
  }
  endCommand();
  return out;
}

export function createWindowsPathGuard(a: WindowsGuardConfig): (call: { name: string; input: unknown }) => ToolDecision {
  const key = (p: string) => win32.resolve(p).toLowerCase();
  const within = (root: string, target: string) => target === root || target.startsWith(root.endsWith('\\') ? root : `${root}\\`);
  const allowed = [key(a.worktree), key(a.tempDir)];
  const denied = a.deniedPaths.map(key);
  const folders: Record<string, string> = {
    HOME: a.home, USERPROFILE: a.home, HOMEPATH: a.home,
    APPDATA: win32.join(a.home, 'AppData', 'Roaming'), LOCALAPPDATA: win32.join(a.home, 'AppData', 'Local'),
  };
  const folder = (whole: string, name: string) => folders[name.toUpperCase()] ?? whole;

  /** The absolute path a word names, or null when it names none the guard judges. */
  const pathOf = (raw: string): string | null => {
    if (!raw || URL.test(raw) || NULL_DEVICE.test(raw)) return null;
    let p = raw
      .replace(/\$env:([A-Za-z_]+)/gi, folder)
      .replace(/\$\{([A-Za-z_]+)\}/g, folder)
      .replace(/\$([A-Za-z_]+)/g, folder)
      .replace(/%([A-Za-z_]+)%/g, folder);
    if (p === '~' || /^~[\\/]/.test(p)) p = win32.join(a.home, p.slice(1));
    const drive = /^\/([A-Za-z])(\/.*)?$/.exec(p);
    if (drive) p = `${drive[1]}:${drive[2] ?? '\\'}`;
    if (/^[A-Za-z]:([\\/]|$)/.test(p) || /^[\\/]/.test(p) || CLIMBS.test(p)) return win32.resolve(a.worktree, p);
    return null;
  };

  const judge = (raw: string, readOnly: boolean): ToolDecision | null => {
    const p = pathOf(raw);
    if (p === null) return null;
    const target = p.toLowerCase();
    if (denied.some(d => within(d, target))) return deny('denied_path');
    if (!readOnly && !allowed.some(r => within(r, target))) return deny('outside_worktree');
    return null;
  };

  return call => {
    const input = (call.input ?? {}) as Record<string, unknown>;
    if (READ_TOOLS.has(call.name)) {
      const raw = input.file_path ?? input.path ?? input.notebook_path;
      if (typeof raw !== 'string') return ALLOW;
      // A search prints what it finds, so one that starts above a denied path is refused as well.
      const searched = call.name === 'Grep' ? pathOf(raw)?.toLowerCase() : undefined;
      return judge(raw, true) ?? (searched && denied.some(d => within(searched, d)) ? deny('denied_path') : ALLOW);
    }
    if (call.name !== 'Bash') return ALLOW;
    for (const words of commands(String(input.command ?? ''))) {
      let program = true;
      for (const word of words) {
        if (program && ASSIGNMENT.test(word)) {
          const d = judge(word.slice(word.indexOf('=') + 1), false);
          if (d) return d;
          continue;
        }
        if (program) { program = false; continue; }
        const sw = SWITCH.exec(word);
        if (sw) {
          const value = sw[1]?.slice(sw[1].indexOf('=') + 1);
          const d = value ? judge(value, false) : null;
          if (d) return d;
          continue;
        }
        const eq = word.startsWith('-') ? word.indexOf('=') : -1;
        if (word.startsWith('-') && eq < 0) continue;
        const d = judge(eq < 0 ? word : word.slice(eq + 1), false);
        if (d) return d;
      }
    }
    return ALLOW;
  };
}
