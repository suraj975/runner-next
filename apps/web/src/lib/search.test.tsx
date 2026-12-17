import { describe, it, expect } from 'vitest';
import type { JobState } from '@runner-next/core';
import type { JobCard } from './api';
import { markParts, matchesOutsideCard, searchJobs } from './search';

const job = (ticketKey: string, repoId: string, branch: string | null = null) => ({ id: ticketKey, ticketKey, repoId, branch }) as JobState;
const jobs = [
  job('SHOP-4432', 'shop-admin-ui', 'runner/shop-4432'),
  job('SHOP-4431', 'shop-admin-ui'),
  job('ABC-3811', 'storefront-ui'),
  job('BLOG-2207', 'blog-ui', 'runner/blog-2207-report-totals'),
];
const cards: Record<string, JobCard> = {
  'SHOP-4432': { title: 'Applications Report opens on the last 7 days', now: null, diff: null },
  'SHOP-4431': { title: 'Side menu icons', now: null, diff: null },
  'ABC-3811': { title: 'Monthly sales report export', now: null, diff: null },
  'BLOG-2207': { title: 'Fix totals row', now: null, diff: null },
};
const keys = (query: string) => searchJobs(jobs, cards, query).map(j => j.ticketKey);

describe('searchJobs', () => {
  it('finds a ticket by its key, with or without the project and the dash, in any case', () => {
    for (const q of ['SHOP-4432', 'shop-4432', 'shop 4432', 'shop4432', '4432']) expect(keys(q), q).toEqual(['SHOP-4432']);
  });

  it('every word must be found, so a second word narrows', () => {
    expect(keys('shop')).toEqual(['SHOP-4432', 'SHOP-4431']);
    expect(keys('shop report')).toEqual(['SHOP-4432']);
    expect(keys('shop nothing')).toEqual([]);
  });

  it('finds a word of the title, a repo and a branch', () => {
    expect(keys('icons')).toEqual(['SHOP-4431']);
    expect(keys('storefront-ui')).toEqual(['ABC-3811']);
    expect(keys('runner/shop-4432')).toEqual(['SHOP-4432']);
    expect(keys('report')).toEqual(['SHOP-4432', 'ABC-3811', 'BLOG-2207']);
  });

  it('an empty query returns every job', () => {
    expect(searchJobs(jobs, cards, '')).toEqual(jobs);
    expect(searchJobs(jobs, cards, '   ')).toEqual(jobs);
  });

  it('a job without a card or a branch is searched by what it has', () => {
    expect(searchJobs([job('NEW-1', 'web')], {}, 'new-1').map(j => j.id)).toEqual(['NEW-1']);
    expect(searchJobs([job('NEW-1', 'web')], {}, 'runner')).toEqual([]);
  });
});

describe('markParts', () => {
  it('splits the text at the match and keeps the text as written', () => {
    expect(markParts('Applications Report opens', 'report')).toEqual([
      { text: 'Applications ', match: false }, { text: 'Report', match: true }, { text: ' opens', match: false },
    ]);
  });

  it('marks the whole key for a query without the dash, and only the number for a number', () => {
    expect(markParts('SHOP-4432', 'shop4432')).toEqual([{ text: 'SHOP-4432', match: true }]);
    expect(markParts('SHOP-4432', 'shop 4432')).toEqual([{ text: 'SHOP', match: true }, { text: '-', match: false }, { text: '4432', match: true }]);
    expect(markParts('SHOP-4432', '4432')).toEqual([{ text: 'SHOP-', match: false }, { text: '4432', match: true }]);
  });

  it('marks every place a word is found, and joins matches that touch', () => {
    expect(markParts('report on reports', 'report')).toEqual([
      { text: 'report', match: true }, { text: ' on ', match: false }, { text: 'report', match: true }, { text: 's', match: false },
    ]);
    expect(markParts('abcd', 'ab bc')).toEqual([{ text: 'abc', match: true }, { text: 'd', match: false }]);
  });

  it('text without a match, and an empty query, come back whole', () => {
    expect(markParts('Side menu icons', 'report')).toEqual([{ text: 'Side menu icons', match: false }]);
    expect(markParts('Side menu icons', ' ')).toEqual([{ text: 'Side menu icons', match: false }]);
  });

  it('is safe with regex characters in the query', () => {
    expect(markParts('Price (net) is a+b', '(net)')).toEqual([{ text: 'Price ', match: false }, { text: '(net)', match: true }, { text: ' is a+b', match: false }]);
    expect(markParts('Price (net) is a+b', 'a+b')).toEqual([{ text: 'Price (net) is ', match: false }, { text: 'a+b', match: true }]);
    for (const q of ['[', '(', '*', '\\', '.*', '?', '$^']) expect(() => markParts('plain text', q), q).not.toThrow();
    expect(markParts('plain text', '.*')).toEqual([{ text: 'plain text', match: false }]);
    expect(searchJobs(jobs, cards, '.*')).toEqual([]);
  });
});

describe('matchesOutsideCard', () => {
  it('names the repo or the branch when a word is found only there', () => {
    expect(matchesOutsideCard(jobs[3]!, cards['BLOG-2207']!, 'report')).toEqual([{ label: 'branch', text: 'runner/blog-2207-report-totals' }]);
    expect(matchesOutsideCard(jobs[2]!, cards['ABC-3811']!, 'storefront')).toEqual([{ label: 'repo', text: 'storefront-ui' }]);
  });

  it('is empty when the key or the title has every word, and for an empty query', () => {
    expect(matchesOutsideCard(jobs[0]!, cards['SHOP-4432']!, 'shop report')).toEqual([]);
    expect(matchesOutsideCard(jobs[0]!, cards['SHOP-4432']!, '')).toEqual([]);
  });

  it('finds a job by any ticket it also covers (plan 64)', () => {
    const covering = { ...job('SHOP-5000', 'shop-admin-ui'), alsoCovers: ['SHOP-5001', 'SHOP-5002'] } as JobState;
    expect(searchJobs([...jobs, covering], cards, 'shop-5002').map(j => j.ticketKey)).toEqual(['SHOP-5000']);
    expect(matchesOutsideCard(covering, { title: 'Refunds', now: null, diff: null }, 'shop-5002')).toEqual([{ label: 'also covers', text: 'SHOP-5002' }]);
  });
});
