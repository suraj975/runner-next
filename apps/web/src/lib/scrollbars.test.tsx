import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const base = /@layer base \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
const outsideBase = css.replace(/@layer base \{[\s\S]*?\n\}/, '');

describe('scrollbars', () => {
  it('the default scrollbar is in the base layer, so a utility such as [scrollbar-width:none] still hides it', () => {
    expect(base).toContain('scrollbar-width: thin');
    expect(outsideBase).not.toMatch(/scrollbar-(width|color)/);
  });

  it('is very thin in Chrome and Safari too', () => {
    expect(base).toMatch(/::-webkit-scrollbar \{ width: 6px; height: 6px; \}/);
  });
});
