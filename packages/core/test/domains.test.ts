import { describe, it, expect } from 'vitest';
import { DomainSchema, RepoProfileSchema, isWildcardDomain } from '../src/index.js';

const problem = (v: string) => {
  const r = DomainSchema.safeParse(v);
  return r.success ? null : r.error.issues[0]!.message;
};

describe('DomainSchema', () => {
  it('accepts a host name with a dot, and a wildcard under one', () => {
    expect(DomainSchema.parse('learn.microsoft.com')).toBe('learn.microsoft.com');
    expect(DomainSchema.parse('pkgs.dev.azure.com')).toBe('pkgs.dev.azure.com');
    expect(DomainSchema.parse('my-feed.example.co.uk')).toBe('my-feed.example.co.uk');
    expect(DomainSchema.parse('*.example.com')).toBe('*.example.com');
  });

  it('lower-cases the host and drops the spaces around it', () => {
    expect(DomainSchema.parse('  Learn.Microsoft.COM ')).toBe('learn.microsoft.com');
  });

  it('refuses a scheme or a path, and says to give the host name only', () => {
    for (const v of ['https://learn.microsoft.com', 'learn.microsoft.com/docs', 'http://learn.microsoft.com/a?b=1', 'learn.microsoft.com:443']) {
      expect(problem(v)).toBe('give the host name only: learn.microsoft.com');
    }
  });

  it('refuses a bare * or a wildcard over a whole ending', () => {
    for (const v of ['*', '*.', '*.com', 'a.*.com', '*example.com', '*.*.example.com']) {
      expect(problem(v)).toBe('name the site, or a wildcard under one name: *.example.com');
    }
  });

  it('refuses spaces, an IP address, localhost and a name without a dot', () => {
    expect(problem('learn microsoft.com')).toBe('a host name has no spaces');
    expect(problem('10.0.0.5')).toBe('an IP address is not a host name'); // public-ok
    expect(problem('[::1]')).toBe('an IP address is not a host name');
    expect(problem('localhost')).toBe('localhost is not a site; give a host name with a dot, like learn.microsoft.com');
    expect(problem('intranet')).toBe('give a host name with a dot, like learn.microsoft.com');
    expect(problem('')).toBe('give a host name with a dot, like learn.microsoft.com');
  });

  it('refuses characters a host name cannot hold, and dashes or dots in the wrong place', () => {
    for (const v of ['under_score.example.com', '-a.example.com', 'a-.example.com', 'a..example.com', '.example.com', 'example.com.', 'exämple.com']) {
      expect(problem(v)).toBe('a host name has only letters, digits, dots and dashes');
    }
  });

  it('says which hosts are wildcards', () => {
    expect(isWildcardDomain('*.example.com')).toBe(true);
    expect(isWildcardDomain('example.com')).toBe(false);
  });
});

describe('a repo profile\'s allowed domains', () => {
  const minimal = { path: '/Users/me/src/app', verify: [{ name: 'test', command: 'npm test' }] };

  it('are held to the same schema', () => {
    expect(RepoProfileSchema.parse({ ...minimal, network: { allowedDomains: ['Registry.npmjs.org', '*.example.com'] } }).network.allowedDomains).toEqual(['registry.npmjs.org', '*.example.com']);
    expect(RepoProfileSchema.safeParse({ ...minimal, network: { allowedDomains: ['https://registry.npmjs.org'] } }).success).toBe(false);
    expect(RepoProfileSchema.safeParse({ ...minimal, network: { allowedDomains: ['*'] } }).success).toBe(false);
  });
});
