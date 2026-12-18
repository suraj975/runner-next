import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** What the person has set up for Claude Code on this computer, for the Skills list of a session (board 39). */
export interface ClaudeSetup {
  skills: string[];
  plugins: Array<{ id: string; name: string; skills: number }>;
  claudeMd: boolean;
}

const skillName = (dir: string, entry: string): string | null => {
  const file = join(dir, entry, 'SKILL.md');
  if (!existsSync(file)) return null;
  return /^---\n[\s\S]*?^name:\s*["']?([^"'\n]+)["']?\s*$/m.exec(readFileSync(file, 'utf8'))?.[1]?.trim() ?? entry;
};

function skillsIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => skillName(dir, e.name)).filter((n): n is string => n !== null).sort();
}

function json(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Read from Claude Code's own folder: the skills there, the plugins its settings turn on, and its CLAUDE.md. */
export function readClaudeSetup(claudeDir: string): ClaudeSetup {
  const enabled = (json(join(claudeDir, 'settings.json')) as { enabledPlugins?: Record<string, unknown> } | null)?.enabledPlugins ?? {};
  const installed = (json(join(claudeDir, 'plugins', 'installed_plugins.json')) as { plugins?: Record<string, Array<{ installPath?: string }>> } | null)?.plugins ?? {};
  const plugins = Object.entries(enabled).filter(([, on]) => on === true).map(([id]) => {
    const path = installed[id]?.at(-1)?.installPath;
    return { id, name: id.split('@')[0]!, skills: path ? skillsIn(join(path, 'skills')).length : 0 };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { skills: skillsIn(join(claudeDir, 'skills')), plugins, claudeMd: existsSync(join(claudeDir, 'CLAUDE.md')) };
}

/** What a session turned off, as flag settings that win over the person's own; nothing when it turned nothing off. */
export function offSettings(skillsOff: string[], claudeDir: string): { skillOverrides?: Record<string, 'off'>; enabledPlugins?: Record<string, false>; claudeMdExcludes?: string[] } | undefined {
  if (skillsOff.length === 0) return undefined;
  const skills = skillsOff.filter(k => k.startsWith('skill:')).map(k => k.slice(6));
  const plugins = skillsOff.filter(k => k.startsWith('plugin:')).map(k => k.slice(7));
  return {
    ...(skills.length ? { skillOverrides: Object.fromEntries(skills.map(n => [n, 'off' as const])) } : {}),
    ...(plugins.length ? { enabledPlugins: Object.fromEntries(plugins.map(id => [id, false as const])) } : {}),
    ...(skillsOff.includes('claude-md') ? { claudeMdExcludes: [join(claudeDir, 'CLAUDE.md')] } : {}),
  };
}
