import { describe, it, expect } from 'vitest';
import { checkLinkRules, findRuleLinks, type LinkRule } from '../src/index.js';

const incident: LinkRule = { name: 'Incidents', pattern: 'INC{number}', url: 'https://desk.example.com/incident/{number}' };
const wiki: LinkRule = { name: 'Confluence', pattern: 'CONF-{id}', url: 'https://wiki.example.com/pages/{id}?from={match}' };
const design: LinkRule = { name: 'Design system', pattern: 'Design system', url: 'https://www.figma.com/file/abc' };

describe('link rules (plan 51)', () => {
  it('finds each rule\'s text and builds its address', () => {
    expect(findRuleLinks('Seen in INC4821 and CONF-PAY-12, see the Design system.', [incident, wiki, design])).toEqual([
      { index: 8, text: 'INC4821', href: 'https://desk.example.com/incident/4821' },
      { index: 20, text: 'CONF-PAY-12', href: 'https://wiki.example.com/pages/PAY-12?from=CONF-PAY-12' },
      { index: 41, text: 'Design system', href: 'https://www.figma.com/file/abc' },
    ]);
  });

  it('matches whole words only, and a placeholder only its own characters', () => {
    expect(findRuleLinks('INC4821x xINC12 INC-12 a/INC5 INC', [incident])).toEqual([]);
    expect(findRuleLinks('design system', [design])).toEqual([]);
  });

  it('URL-encodes what it puts in the address', () => {
    const r: LinkRule = { name: 'Search', pattern: 'DOC-{id}', url: 'https://x.example.com/?q={id}' };
    expect(findRuleLinks('DOC-a_b', [r])[0]!.href).toBe('https://x.example.com/?q=a_b');
    const spaced: LinkRule = { name: 'Words', pattern: 'Run book', url: 'https://x.example.com/{match}' };
    expect(findRuleLinks('the Run book', [spaced])[0]!.href).toBe('https://x.example.com/Run%20book');
  });

  it('lets the first rule win where two match the same text', () => {
    const other: LinkRule = { name: 'Other desk', pattern: 'INC{number}', url: 'https://other.example.com/{number}' };
    expect(findRuleLinks('INC7', [other, incident])).toEqual([{ index: 0, text: 'INC7', href: 'https://other.example.com/7' }]);
  });

  it('accepts good rules and refuses bad ones with the reason', () => {
    expect(checkLinkRules([incident, wiki, design])).toBeNull();
    expect(checkLinkRules([{ ...incident, url: 'http://desk.example.com/{number}' }])).toMatch(/https:\/\//);
    expect(checkLinkRules([{ ...incident, url: 'https://desk.example.com/{ticket}' }])).toMatch(/\{ticket\}/);
    expect(checkLinkRules([{ ...incident, url: 'https://desk.example.com/{id}' }])).toMatch(/\{id\}/);
    expect(checkLinkRules([{ ...incident, pattern: 'A{number}{id}{number}' }])).toMatch(/two placeholders/);
    expect(checkLinkRules([{ ...incident, pattern: 'A{number}-{number}' }])).toMatch(/once/);
    expect(checkLinkRules([{ ...incident, pattern: 'X' }])).toMatch(/2 to 80/);
    expect(checkLinkRules([{ ...incident, pattern: 'INC{num}' }])).toMatch(/\{num\}/);
    expect(checkLinkRules([{ ...incident, pattern: '{number}' }])).toMatch(/text of its own/);
    expect(checkLinkRules([{ ...incident, name: ' ' }])).toMatch(/name/);
    expect(checkLinkRules(Array.from({ length: 31 }, () => incident))).toMatch(/30/);
  });
});
