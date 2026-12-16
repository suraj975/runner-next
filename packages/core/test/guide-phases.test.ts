import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TEMPLATES, templateFor, type PhaseDef } from '../src/index.js';

const guide = readFileSync(fileURLToPath(new URL('../../../guide/phases.md', import.meta.url)), 'utf8');

/** The rows of the guide's phase table, by phase id. */
function rows(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const line of guide.split(/\r?\n/)) {
    const m = /^\| `([a-z_]+)` \|(.*)\|$/.exec(line);
    if (m) out.set(m[1]!, m[2]!.split('|').map(c => c.trim()));
  }
  return out;
}

const RUN_BY: Record<PhaseDef['kind'], string> = { agent: 'an agent', runner: 'the runner', gate: 'you' };
const ON_FAIL = (p: PhaseDef) => p.kind === 'gate' ? 'waits for you' : p.onFail === 'retry' ? 'runs again' : p.onFail === 'needs_input' ? 'waits for you'
  : p.kind === 'agent' ? `back to ${p.onFail} when changes are asked for; runs again when it gave nothing` : `back to ${p.onFail}`;

describe('guide/phases.md', () => {
  const phases = new Map<string, PhaseDef>();
  for (const t of Object.values(TEMPLATES)) for (const p of templateFor({ templateId: t.id, prGate: true }).phases) phases.set(p.id, p);

  it('has one row for every phase of every template, and no other', () => {
    expect([...rows().keys()].sort()).toEqual([...phases.keys()].sort());
  });

  it('says who runs each phase, its access, its attempts and what a failure does, as the templates do', () => {
    for (const [id, p] of phases) {
      const [runBy, access, , attempts, onFail] = rows().get(id)!;
      expect(`${id}: ${runBy}`).toBe(`${id}: ${RUN_BY[p.kind]}`);
      expect(`${id}: ${access}`).toBe(`${id}: ${p.access ?? '-'}`);
      expect(`${id}: ${attempts}`).toBe(`${id}: ${p.kind === 'gate' ? '-' : String(p.maxAttempts)}`);
      expect(`${id}: ${onFail}`).toBe(`${id}: ${ON_FAIL(p)}`);
    }
  });

  it('lists the phases of each template in order', () => {
    for (const t of Object.values(TEMPLATES)) expect(guide).toContain(`\`${t.id}\`: ${t.phases.map(p => p.id).join(' → ')}`);
  });
});
