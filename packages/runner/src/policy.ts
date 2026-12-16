import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ToolDecision } from '@runner-next/providers';

const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep']);
const GIT_WRITE = /\bgit\s+(push|commit|remote|config)\b/;
const WRITING_COMMAND = /(^|[;&|]\s*)(rm|mv|cp|tee|npm|pnpm|yarn|dotnet|make)\b/;
const QUOTED = /"[^"]*"|'[^']*'/g;
const HARMLESS_REDIRECT = /\d*>&\d+|&?\d*>>?\s*\/dev\/null(?![\w./-])/g;

/** A `>` that sends output to a file. Merging streams, `/dev/null` and a `>` inside quotes write nothing. */
const redirectsToFile = (command: string) => command.replace(QUOTED, ' ').replace(HARMLESS_REDIRECT, ' ').includes('>');

const deny = (reason: string): ToolDecision => ({ allow: false, reason });
const ALLOW: ToolDecision = { allow: true };

/** Resolves symlinks in the longest existing prefix, so `/var/x` and `/private/var/x` compare equal. */
function realish(path: string): string {
  const rest: string[] = [];
  let p = path;
  for (;;) {
    try {
      return join(realpathSync(p), ...rest.reverse());
    } catch {
      const parent = dirname(p);
      if (parent === p) return path;
      rest.push(basename(p));
      p = parent;
    }
  }
}

/** A guardrail in front of the OS sandbox, not a replacement for it. */
export function createPolicy(a: { access: 'read' | 'write'; worktree: string; forbiddenPaths: string[]; deniedReadPaths?: string[] }): (call: { name: string; input: unknown }) => ToolDecision {
  const root = realish(resolve(a.worktree));
  const denied = (a.deniedReadPaths ?? []).map(p => realish(resolve(p)));
  const within = (dir: string, target: string) => !/^\.\.($|[\\/])/.test(relative(dir, target)) && !isAbsolute(relative(dir, target));
  return call => {
    const input = (call.input ?? {}) as Record<string, unknown>;
    // Claude's file tools run in its own process, outside the sandbox that keeps a command from these paths.
    if (READ_TOOLS.has(call.name)) {
      const raw = input.file_path ?? input.path;
      if (typeof raw !== 'string' || !raw) return ALLOW;
      const target = realish(resolve(a.worktree, raw));
      const search = call.name === 'Grep';
      return denied.some(d => within(d, target) || (search && within(target, d))) ? deny('denied_path') : ALLOW;
    }
    if (EDIT_TOOLS.has(call.name)) {
      if (a.access === 'read') return deny('read_only_phase');
      const raw = String(input.file_path ?? input.notebook_path ?? input.path ?? '');
      const target = realish(isAbsolute(raw) ? resolve(raw) : resolve(a.worktree, raw));
      const rel = relative(root, target);
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return deny('outside_worktree');
      const posix = rel.split(sep).join('/');
      if (a.forbiddenPaths.some(f => posix === f.replace(/\/$/, '') || posix.startsWith(f.endsWith('/') ? f : `${f}/`))) return deny('forbidden_path');
      return ALLOW;
    }
    if (call.name === 'Bash') {
      const command = String(input.command ?? '');
      if (GIT_WRITE.test(command)) return deny('git_write_reserved');
      if (a.access === 'read' && (WRITING_COMMAND.test(command) || redirectsToFile(command))) return deny('read_only_phase');
    }
    return ALLOW;
  };
}
