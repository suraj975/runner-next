import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('the setup skill an agent finds in a clone', () => {
  it('is the same for Claude Code and Codex, and sends the agent to the setup guide', () => {
    const claude = read('.claude/skills/set-up-runner-next/SKILL.md');
    expect(read('.agents/skills/set-up-runner-next/SKILL.md')).toBe(claude);
    expect(claude.replaceAll('\r\n', '\n')).toMatch(/^---\nname: set-up-runner-next\ndescription: .+\n---\n/);
    expect(claude).toContain('guide/agent-setup.md');
    expect(existsSync(join(root, 'guide/agent-setup.md'))).toBe(true);
  });

  // In the exported copy, public/AGENTS.md has been laid over AGENTS.md and public/ is gone.
  it('is pointed to from the AGENTS.md that is published', () => {
    const published = existsSync(join(root, 'public/AGENTS.md')) ? 'public/AGENTS.md' : 'AGENTS.md';
    expect(read(published)).toContain('guide/agent-setup.md');
  });
});
