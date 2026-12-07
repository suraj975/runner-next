import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorCodesIn } from '../../../scripts/lib/error-codes.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const walk = (d: string): string[] => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []; });

describe('guide/errors.md', () => {
  it('finds the code that ends an error, across lines and with commas in its message', () => {
    expect(errorCodesIn("throw new HttpError(409, `a, b (c)`,\n 'one_code'); new CommandError('x', 'two_code');")).toEqual(['one_code', 'two_code']);
  });

  it('has a line for every named error code in the control plane and core, and none that no longer exists', () => {
    const inCode = new Set([join(root, 'packages/control-plane/src'), join(root, 'packages/core/src')].flatMap(walk).flatMap(f => errorCodesIn(readFileSync(f, 'utf8'))));
    const guide = readFileSync(join(root, 'guide/errors.md'), 'utf8');
    const inGuide = new Set([...guide.matchAll(/^\| `([a-z_]+)` \|/gm)].map(m => m[1]!));
    expect([...inCode].filter(c => !inGuide.has(c)).sort()).toEqual([]);
    expect([...inGuide].filter(c => !inCode.has(c)).sort()).toEqual([]);
  });
});
