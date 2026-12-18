import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readClaudeSetup } from '../src/claude-setup.js';

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rn-claude-'));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  return dir;
}

describe('readClaudeSetup (board 39)', () => {
  it('lists the person\'s skills, the plugins their settings turn on with how many skills each has, and their CLAUDE.md', () => {
    const plugins = mkdtempSync(join(tmpdir(), 'rn-plugins-'));
    mkdirSync(join(plugins, 'sp', 'skills', 'brainstorming'), { recursive: true });
    writeFileSync(join(plugins, 'sp', 'skills', 'brainstorming', 'SKILL.md'), '---\nname: brainstorming\n---\n');
    mkdirSync(join(plugins, 'sp', 'skills', 'tdd'), { recursive: true });
    writeFileSync(join(plugins, 'sp', 'skills', 'tdd', 'SKILL.md'), '---\nname: tdd\n---\n');
    const dir = folder({
      'skills/graphify/SKILL.md': '---\nname: graphify\ndescription: "a graph"\n---\nBody',
      'skills/no-front/SKILL.md': 'Just text',
      'skills/not-a-skill/readme.txt': 'x',
      'CLAUDE.md': '# mine',
      'settings.json': JSON.stringify({ enabledPlugins: { 'superpowers@official': true, 'off@official': false } }),
      'plugins/installed_plugins.json': JSON.stringify({ version: 2, plugins: {
        'superpowers@official': [{ scope: 'user', installPath: join(plugins, 'sp') }], 'off@official': [{ scope: 'user', installPath: '/nowhere' }],
      } }),
    });
    expect(readClaudeSetup(dir)).toEqual({
      skills: ['graphify', 'no-front'], plugins: [{ id: 'superpowers@official', name: 'superpowers', skills: 2 }], claudeMd: true,
    });
  });

  it('is empty where Claude Code has not been set up', () => {
    expect(readClaudeSetup(join(tmpdir(), 'rn-no-such-claude'))).toEqual({ skills: [], plugins: [], claudeMd: false });
  });
});
