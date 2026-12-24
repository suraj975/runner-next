import { describe, expect, it } from 'vitest';
import { commitHref, splitRefs, ticketHref, type Links } from './links';

const azure: Links = { jira: 'https://acme.atlassian.net', projects: ['EST', 'MUL'], code: { provider: 'azure-devops', web: 'https://dev.azure.com/acme/Refunds/_git/admin' }, branch: 'runner/est-3811-d192f656' };
const github: Links = { jira: null, projects: [], code: { provider: 'github', web: 'https://github.com/acme/app' }, branch: null };
const hrefs = (text: string, l: Links) => splitRefs(text, l).filter(p => typeof p !== 'string').map(p => (p as { text: string; href: string }));

describe('splitRefs', () => {
  it('links ticket keys of known projects to Jira, and nothing else that looks like one', () => {
    expect(hrefs('Same as EST-3790 and MUL-12, not UTF-8 or ISO-9001 or ABC-1.', azure)).toEqual([
      { text: 'EST-3790', href: 'https://acme.atlassian.net/browse/EST-3790' },
      { text: 'MUL-12', href: 'https://acme.atlassian.net/browse/MUL-12' },
    ]);
    expect(hrefs('EST-3790', { ...azure, jira: null })).toEqual([]);
  });

  it('links the job\'s own ticket from another tool to its address, whatever it is called (plan 72)', () => {
    const l = { ...azure, tickets: { 'GH-12': 'https://github.com/acme/shop/issues/12', 'dark-mode': 'https://notion.test/x' } };
    expect(hrefs('GH-12 and GH-13', l)).toEqual([{ text: 'GH-12', href: 'https://github.com/acme/shop/issues/12' }]);
    expect(ticketHref(l, 'dark-mode')).toBe('https://notion.test/x');
    expect(ticketHref({ ...l, projects: ['DEMO'] }, 'DEMO-5')).toBe('https://acme.atlassian.net/browse/DEMO-5');
  });

  it('links pull requests, work items and the branch on Azure DevOps', () => {
    expect(hrefs('PR !482, PR 483, PR #484, AB#9921 on runner/est-3811-d192f656.', azure)).toEqual([
      { text: '!482', href: 'https://dev.azure.com/acme/Refunds/_git/admin/pullrequest/482' },
      { text: 'PR 483', href: 'https://dev.azure.com/acme/Refunds/_git/admin/pullrequest/483' },
      { text: 'PR #484', href: 'https://dev.azure.com/acme/Refunds/_git/admin/pullrequest/484' },
      { text: 'AB#9921', href: 'https://dev.azure.com/acme/Refunds/_workitems/edit/9921' },
      { text: 'runner/est-3811-d192f656', href: 'https://dev.azure.com/acme/Refunds/_git/admin?version=GBrunner%2Fest-3811-d192f656' },
    ]);
    expect(hrefs('step #3 of the plan', azure)).toEqual([]);
  });

  it('links #n as a pull request on GitHub, and not inside words', () => {
    expect(hrefs('Fixed in #12 and PR 13; not a#14 or Hi!15.', github)).toEqual([
      { text: '#12', href: 'https://github.com/acme/app/pull/12' },
      { text: 'PR 13', href: 'https://github.com/acme/app/pull/13' },
    ]);
    expect(hrefs('AB#9921', github)).toEqual([]);
  });

  it('keeps the text around the links, in order', () => {
    expect(splitRefs('See EST-1, then !2.', azure).map(p => typeof p === 'string' ? p : p.text)).toEqual(['See ', 'EST-1', ', then ', '!2', '.']);
  });
});

describe('commitHref', () => {
  it('links a commit hash of 7 to 40 hex characters with a letter in it', () => {
    expect(commitHref('53f928f', azure)).toBe('https://dev.azure.com/acme/Refunds/_git/admin/commit/53f928f');
    expect(commitHref('53f928f', github)).toBe('https://github.com/acme/app/commit/53f928f');
    expect(commitHref('1234567', github)).toBeNull();
    expect(commitHref('53f92', github)).toBeNull();
    expect(commitHref('main', github)).toBeNull();
    expect(commitHref('53f928f', { ...github, code: null })).toBeNull();
  });
});

describe('more links (plan 51)', () => {
  const rules = [
    { name: 'Incidents', pattern: 'INC{number}', url: 'https://desk.example.com/incident/{number}' },
    { name: 'Jira look-alike', pattern: 'EST-{number}', url: 'https://wrong.example.com/{number}' },
  ];
  const l: Links = { ...azure, rules, jobProjects: ['EST', 'MANUAL'], jobId: 'job-1', files: ['src/pages/JobPage.tsx', 'multiply.mjs', 'a/index.ts', 'b/index.ts'] };
  const parts = (text: string) => splitRefs(text, l).filter(p => typeof p !== 'string');

  it('links the operator\'s rules, and a built-in link wins over a rule', () => {
    expect(parts('Timeout in INC4821, like EST-1.')).toEqual([
      { text: 'INC4821', href: 'https://desk.example.com/incident/4821' },
      { text: 'EST-1', href: 'https://acme.atlassian.net/browse/EST-1' },
    ]);
  });

  it('opens the job of a key that is not in Jira, here in the app', () => {
    expect(parts('Same as MANUAL-60; not OTHER-2.')).toEqual([{ text: 'MANUAL-60', href: '#/key/MANUAL-60', internal: true }]);
    expect(parts('MANUAL-60 and EST-2')[1]).toEqual({ text: 'EST-2', href: 'https://acme.atlassian.net/browse/EST-2' });
  });

  it('opens a changed file in the Changes tab, by path or by a name only one changed file has', () => {
    expect(parts('Changed src/pages/JobPage.tsx and multiply.mjs. Also JobPage.tsx.')).toEqual([
      { text: 'src/pages/JobPage.tsx', href: '#/jobs/job-1?file=src%2Fpages%2FJobPage.tsx', internal: true },
      { text: 'multiply.mjs', href: '#/jobs/job-1?file=multiply.mjs', internal: true },
      { text: 'JobPage.tsx', href: '#/jobs/job-1?file=src%2Fpages%2FJobPage.tsx', internal: true },
    ]);
  });

  it('leaves a name two changed files share, an unchanged file, and part of a longer name as text', () => {
    expect(parts('index.ts, utils.mjs, multiply.mjs.bak, old/multiply.mjs')).toEqual([]);
    expect(parts('a/index.ts')).toEqual([{ text: 'a/index.ts', href: '#/jobs/job-1?file=a%2Findex.ts', internal: true }]);
  });

  it('opens a file a session made on the session page', () => {
    const l: Links = { jira: 'https://acme.atlassian.net', projects: ['EST'], code: null, branch: null, sessionId: 's1', files: ['demo-flowmap.html'] };
    expect(splitRefs('I made **x**: demo-flowmap.html for EST-3988.', l).filter(p => typeof p !== 'string')).toEqual([
      { text: 'demo-flowmap.html', href: '#/sessions/s1?file=demo-flowmap.html', internal: true },
      { text: 'EST-3988', href: 'https://acme.atlassian.net/browse/EST-3988' },
    ]);
  });
});
