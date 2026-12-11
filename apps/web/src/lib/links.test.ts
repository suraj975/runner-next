import { describe, expect, it } from 'vitest';
import { commitHref, splitRefs, type Links } from './links';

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
