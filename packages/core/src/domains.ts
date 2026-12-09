import { z } from 'zod';

const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const HOST = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`);
const EXAMPLE = 'learn.microsoft.com';

/** Why a lower-cased, trimmed value is not a domain the sandbox list takes; null when it is one. */
export function domainProblem(value: string): string | null {
  if (/\s/.test(value)) return 'a host name has no spaces';
  if (value.includes('*')) {
    return /^\*\.[^*]+$/.test(value) && HOST.test(value.slice(2)) ? null : 'name the site, or a wildcard under one name: *.example.com';
  }
  if (value.includes('://') || value.includes('/') || /:\d+$/.test(value)) {
    const host = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/:?#].*$/, '');
    return `give the host name only: ${HOST.test(host) ? host : EXAMPLE}`;
  }
  if (/^\d+(\.\d+){3}$/.test(value) || value.includes(':') || value.startsWith('[')) return 'an IP address is not a host name';
  if (value === 'localhost') return `localhost is not a site; give a host name with a dot, like ${EXAMPLE}`;
  if (value === '' || /^[a-z0-9-]+$/.test(value)) return `give a host name with a dot, like ${EXAMPLE}`;
  return HOST.test(value) ? null : 'a host name has only letters, digits, dots and dashes';
}

/**
 * A domain the agent's sandbox may reach: a host name with at least one dot, or `*.` and such a host name. One schema
 * for the repo profile, the Settings routes and the Settings page, so they refuse the same things in the same words.
 */
export const DomainSchema = z.string().trim().toLowerCase().superRefine((value, ctx) => {
  const problem = domainProblem(value);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/** The operator's choices when an agent asks for a site (plan 44); the job page and the runner read the same words. */
export const DOMAIN_CHOICES = { all: 'Allow for all repos', repo: 'Allow for this repo', no: 'Not allowed' } as const;

export const isWildcardDomain = (host: string) => host.startsWith('*.');
