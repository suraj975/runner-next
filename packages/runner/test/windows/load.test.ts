import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { initWindows, win } from '../../src/windows/load.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const rel = (from: string, to: string) => relative(from, to).split(sep).join('/');

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name);
    if (name === 'node_modules' || name === 'dist') return [];
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(name) ? [p] : [];
  });
}

/** Every module a file imports, statically or with import(). */
const imports = (file: string) =>
  [...readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)].map(m => m[1]!);

describe('the Windows code is kept apart', () => {
  it('is not loaded on macOS or Linux', async () => {
    expect(await initWindows('darwin')).toBeNull();
    expect(await initWindows('linux')).toBeNull();
    // On Windows the test setup has loaded it, as the runner does at start.
    if (process.platform !== 'win32') expect(win()).toBeNull();
  });

  it('is reached from the rest of the runner only through windows/load', () => {
    const src = join(root, 'packages/runner/src');
    const outside = files(src, /\.ts$/).filter(f => !rel(src, f).startsWith('windows/'));
    const bad = outside.flatMap(f => imports(f).filter(i => /(^|\/)windows\//.test(i) && !/windows\/load\.js$/.test(i)).map(i => `${rel(root, f)}: ${i}`));
    expect(bad).toEqual([]);
  });

  it('is reached from the scripts only through scripts/lib/windows/load.mjs', () => {
    const scripts = join(root, 'scripts');
    const outside = files(scripts, /\.(mjs|js|ts)$/).filter(f => !/^(lib\/windows|test)\//.test(rel(scripts, f)));
    const bad = outside.flatMap(f => imports(f).filter(i => /(^|\/)windows\//.test(i) && !/windows\/load\.mjs$/.test(i)).map(i => `${rel(root, f)}: ${i}`));
    expect(bad).toEqual([]);
  });

  it('the scripts\' loader imports the Windows code only on Windows', () => {
    const load = readFileSync(join(root, 'scripts/lib/windows/load.mjs'), 'utf8');
    expect(load).toMatch(/process\.platform === 'win32' \? await import\('\.\/index\.mjs'\) : null/);
    expect(load).not.toMatch(/^import /m);
  });

  it('load.ts imports the Windows code only on demand', () => {
    const load = readFileSync(join(root, 'packages/runner/src/windows/load.ts'), 'utf8');
    expect(load).not.toMatch(/^import\s+(?!type\b)[^;]*from\s+['"]\.\/(?!load)/m);
  });
});
