// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { DOMAIN_CHOICES } from '@runner-next/core';
import { ApiError } from '../lib/api';
import { DomainRequest } from './DomainRequest';

afterEach(cleanup);

const setup = (allow = vi.fn(async (_: 'all' | 'repo') => {})) => {
  const answer = vi.fn(async (_: string) => {});
  render(<DomainRequest host="registry.npmjs.org" question="The agent needs to reach registry.npmjs.org: npm view @scope/kit fails" repoName="admin-ui" allow={allow} answer={answer} />);
  return { allow, answer };
};

describe('a site the agent asks for', () => {
  it('shows the host, the agent\'s reason and three choices', () => {
    setup();
    expect(screen.getByRole('region', { name: 'The agent needs a site' })).toBeTruthy();
    expect(screen.getByText('registry.npmjs.org')).toBeTruthy();
    expect(screen.getByText(/npm view @scope\/kit fails/)).toBeTruthy();
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Allow for all repos', 'Allow for admin-ui', 'Not allowed']);
  });

  it('allowing adds the domain where chosen, then answers so the agent goes on', async () => {
    const { allow, answer } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Allow for admin-ui' }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith(DOMAIN_CHOICES.repo));
    expect(allow).toHaveBeenCalledWith('repo');
    cleanup();
    const second = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Allow for all repos' }));
    await waitFor(() => expect(second.answer).toHaveBeenCalledWith(DOMAIN_CHOICES.all));
    expect(second.allow).toHaveBeenCalledWith('all');
  });

  it('a domain someone allowed meanwhile still answers', async () => {
    const { answer } = setup(vi.fn(async () => { throw new ApiError(409, 'domain_exists', 'already allowed'); }));
    fireEvent.click(screen.getByRole('button', { name: 'Allow for all repos' }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith(DOMAIN_CHOICES.all));
  });

  it('another error is shown and nothing is answered', async () => {
    const { answer } = setup(vi.fn(async () => { throw new ApiError(400, 'domain_invalid', 'give the host name only'); }));
    fireEvent.click(screen.getByRole('button', { name: 'Allow for all repos' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('give the host name only'));
    expect(answer).not.toHaveBeenCalled();
  });

  it('not allowed only answers', async () => {
    const { allow, answer } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Not allowed' }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith(DOMAIN_CHOICES.no));
    expect(allow).not.toHaveBeenCalled();
  });
});
