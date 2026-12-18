// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

class ApiError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }

type Listing = { shared: Array<{ host: string; addedBy: string; addedAt: string }>; repos: Array<{ repoId: string; hosts: string[] }> };
let listing: Listing;
const repos = [{ id: 'admin-ui', name: 'Admin UI' }, { id: 'policy-api', name: 'Policy API' }, { id: 'demo', name: 'Demo' }];
const jobs = [
  { id: 'j1', repoId: 'admin-ui', status: 'running' }, { id: 'j2', repoId: 'policy-api', status: 'running' },
  { id: 'j3', repoId: 'policy-api', status: 'waiting' }, { id: 'j4', repoId: 'demo', status: 'done' },
];
const addAllowedDomain = vi.fn(async (host: string, repoId?: string) => {
  if (listing.shared.some(d => d.host === host)) throw new ApiError(409, 'domain_exists', `${host} is already allowed in all repos`);
  if (repoId) listing.repos.find(r => r.repoId === repoId)!.hosts.push(host);
  else listing.shared.push({ host, addedBy: 'alice', addedAt: '2026-11-30T10:00:00.000Z' });
  return { host, repoId: repoId ?? null };
});
const removeAllowedDomain = vi.fn(async (host: string, repoId?: string) => {
  if (repoId) { const r = listing.repos.find(x => x.repoId === repoId)!; r.hosts = r.hosts.filter(h => h !== host); }
  else listing.shared = listing.shared.filter(d => d.host !== host);
  return { removed: host, repoId: repoId ?? null, stillAllowedIn: repoId ? [] : listing.repos.filter(r => r.hosts.includes(host)).map(r => r.repoId) };
});
const setSessionDefaults = vi.fn(async (off: string[]) => ({ skillsOff: off }));
vi.mock('../lib/api', () => ({
  api: {
    allowedDomains: vi.fn(async () => structuredClone(listing)),
    jira: vi.fn(async () => ({ site: null, token: 'missing' })),
    runners: vi.fn(async () => []),
    addAllowedDomain: (host: string, repoId?: string) => addAllowedDomain(host, repoId),
    removeAllowedDomain: (host: string, repoId?: string) => removeAllowedDomain(host, repoId),
    repos: vi.fn(async () => repos),
    jobs: vi.fn(async () => ({ jobs, cards: {} })),
    linkRules: vi.fn(async () => ({ rules: [], updatedBy: null, updatedAt: null })),
    sessionSetup: vi.fn(async () => ({ runners: [{ id: 'mac', name: 'my-mac', lastSeenAt: null, setup: { skills: ['graphify'], plugins: [{ id: 'superpowers@official', name: 'superpowers', skills: 14 }], claudeMd: true } }], defaults: { skillsOff: ['plugin:superpowers@official'] } })),
    setSessionDefaults: (off: string[]) => setSessionDefaults(off),
  },
}));

const { SettingsPage } = await import('./SettingsPage');

beforeEach(() => {
  listing = {
    shared: [
      { host: 'registry.npmjs.org', addedBy: 'alice', addedAt: '2026-11-28T09:00:00.000Z' },
      { host: 'pkgs.dev.azure.com', addedBy: 'bob', addedAt: '2026-11-29T09:00:00.000Z' },
    ],
    repos: [{ repoId: 'admin-ui', hosts: ['api.figma.com', 'api.nuget.org'] }, { repoId: 'policy-api', hosts: ['api.nuget.org', 'pkgs.dev.azure.com'] }, { repoId: 'demo', hosts: [] }],
  };
});
afterEach(() => { cleanup(); addAllowedDomain.mockClear(); removeAllowedDomain.mockClear(); });

const section = () => screen.findByRole('region', { name: 'Allowed domains' });
const rows = (within_: HTMLElement) => within(within(within_).getByRole('table', { name: 'Allowed domains' })).getAllByRole('row').slice(1);
const type = (s: HTMLElement, host: string) => fireEvent.change(within(s).getByRole('textbox', { name: 'Domain' }), { target: { value: host } });
const submit = (s: HTMLElement) => fireEvent.click(within(s).getByRole('button', { name: 'Add domain' }));

describe('Settings: allowed domains', () => {
  it('lists each domain with where it is allowed and who added it; a repo\'s own is one row naming its repos', async () => {
    render(<SettingsPage />);
    const s = await section();
    await waitFor(() => expect(rows(s)).toHaveLength(5));
    const cells = rows(s).map(r => within(r).getAllByRole('cell').slice(0, 3).map(c => c.textContent));
    expect(cells).toEqual([
      ['pkgs.dev.azure.com', 'All repos', expect.stringMatching(/^by bob · /)],
      ['registry.npmjs.org', 'All repos', expect.stringMatching(/^by alice · /)],
      ['api.figma.com', 'Admin UI', 'in the repo profile'],
      ['api.nuget.org', 'Admin UI, Policy API', 'in the repo profile'],
      ['pkgs.dev.azure.com', 'Policy API', 'in the repo profile'],
    ]);
    expect(s.textContent).toContain('5 domains');
    expect(s.textContent).toMatch(/applies to the next phase that starts/);
  });

  it('adds a domain to all repos, or to the one repo chosen', async () => {
    render(<SettingsPage />);
    const s = await section();
    type(s, 'Learn.Microsoft.com');
    submit(s);
    await waitFor(() => expect(addAllowedDomain).toHaveBeenCalledWith('learn.microsoft.com', undefined));
    await waitFor(() => expect(rows(s)).toHaveLength(6));
    expect((within(s).getByRole('textbox', { name: 'Domain' }) as HTMLInputElement).value).toBe('');

    type(s, 'api.example.org');
    fireEvent.change(within(s).getByRole('combobox', { name: 'Allowed in' }), { target: { value: 'demo' } });
    submit(s);
    await waitFor(() => expect(addAllowedDomain).toHaveBeenLastCalledWith('api.example.org', 'demo'));
  });

  it('says under the box why an input cannot be saved, without asking the server, and in the route\'s words when it refuses', async () => {
    render(<SettingsPage />);
    const s = await section();
    type(s, 'https://learn.microsoft.com/en-us/');
    submit(s);
    expect(within(s).getByRole('alert').textContent).toBe('give the host name only: learn.microsoft.com');
    type(s, '*');
    submit(s);
    expect(within(s).getByRole('alert').textContent).toBe('name the site, or a wildcard under one name: *.example.com');
    expect(addAllowedDomain).not.toHaveBeenCalled();

    type(s, 'registry.npmjs.org');
    submit(s);
    await waitFor(() => expect(within(s).getByRole('alert').textContent).toBe('registry.npmjs.org is already allowed in all repos'));
    type(s, 'registry.npmjs.or');
    expect(within(s).queryByRole('alert')).toBeNull();
  });

  it('asks before allowing a wildcard or a site anyone can upload to, and adds nothing when the answer is no', async () => {
    render(<SettingsPage />);
    const s = await section();
    type(s, '*.example.com');
    submit(s);
    let dialog = await screen.findByRole('dialog', { name: 'Allow *.example.com?' });
    expect(dialog.textContent).toMatch(/every site under example\.com/);
    expect(dialog.textContent).toMatch(/could send code from the working copy/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave it out' }));
    expect(addAllowedDomain).not.toHaveBeenCalled();

    type(s, 'gist.github.com');
    submit(s);
    dialog = await screen.findByRole('dialog', { name: 'Allow gist.github.com?' });
    expect(dialog.textContent).toMatch(/Anyone can upload to gist\.github\.com/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Allow domain' }));
    await waitFor(() => expect(addAllowedDomain).toHaveBeenCalledWith('gist.github.com', undefined));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Remove asks first, naming the repos affected and how many of their jobs are running', async () => {
    render(<SettingsPage />);
    const s = await section();
    await waitFor(() => expect(rows(s)).toHaveLength(5));
    fireEvent.click(within(rows(s)[0]!).getByRole('button', { name: 'Remove pkgs.dev.azure.com from all repos' }));
    let dialog = await screen.findByRole('dialog', { name: 'Remove pkgs.dev.azure.com?' });
    expect(dialog.textContent).toContain('Allowed in all 3 repos: Admin UI, Policy API and Demo.');
    expect(dialog.textContent).toContain('2 of their jobs are running now');
    expect(dialog.textContent).toContain('Policy API lists it in its own profile and keeps it.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    expect(removeAllowedDomain).not.toHaveBeenCalled();

    fireEvent.click(within(rows(s)[3]!).getByRole('button', { name: 'Remove api.nuget.org from Admin UI, Policy API' }));
    dialog = await screen.findByRole('dialog', { name: 'Remove api.nuget.org?' });
    expect(dialog.textContent).toContain('Allowed in Admin UI and Policy API.');
    expect(dialog.textContent).toContain('2 of their jobs are running now');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove domain' }));
    await waitFor(() => expect(removeAllowedDomain.mock.calls).toEqual([['api.nuget.org', 'admin-ui'], ['api.nuget.org', 'policy-api']]));
    await waitFor(() => expect(rows(s)).toHaveLength(4));
  });

  it('after a shared domain is removed, says which repos still allow it themselves', async () => {
    render(<SettingsPage />);
    const s = await section();
    await waitFor(() => expect(rows(s)).toHaveLength(5));
    fireEvent.click(within(rows(s)[0]!).getByRole('button', { name: 'Remove pkgs.dev.azure.com from all repos' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove domain' }));
    await waitFor(() => expect(removeAllowedDomain).toHaveBeenCalledWith('pkgs.dev.azure.com', undefined));
    expect((await within(s).findByRole('status')).textContent).toBe('pkgs.dev.azure.com is no longer allowed in all repos. Policy API still allows it, from its own profile.');
  });

  it('offers the often needed domains with one click each, and not one already allowed in all repos', async () => {
    listing.shared.push({ host: 'nodejs.org', addedBy: 'alice', addedAt: '2026-11-28T09:00:00.000Z' });
    render(<SettingsPage />);
    const s = await section();
    const often = await within(s).findByRole('group', { name: 'Often needed' });
    await waitFor(() => expect(within(often).getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual([
      'Allow github.com in all repos', 'Allow raw.githubusercontent.com in all repos', 'Allow developer.mozilla.org in all repos', 'Allow pypi.org in all repos',
    ]));
    fireEvent.click(within(often).getByRole('button', { name: 'Allow pypi.org in all repos' }));
    await waitFor(() => expect(addAllowedDomain).toHaveBeenCalledWith('pypi.org', undefined));
    await waitFor(() => expect(within(often).queryByRole('button', { name: 'Allow pypi.org in all repos' })).toBeNull());

    // A code host is on the list of sites anyone can upload to, so it asks like a typed one.
    fireEvent.click(within(often).getByRole('button', { name: 'Allow github.com in all repos' }));
    expect(await screen.findByRole('dialog', { name: 'Allow github.com?' })).toBeTruthy();
  });

  it('with nothing allowed, says the sandbox reaches no site', async () => {
    listing = { shared: [], repos: [{ repoId: 'demo', hosts: [] }] };
    render(<SettingsPage />);
    const s = await section();
    await waitFor(() => expect(s.textContent).toContain('No domain is allowed'));
    expect(within(s).queryByRole('table')).toBeNull();
  });

  it('lists what new sessions turn off, and changes it (board 39)', async () => {
    render(<SettingsPage />);
    const card = await screen.findByRole('group', { name: 'Skills' });
    expect(within(card).getByRole('checkbox', { name: /superpowers/ })).toHaveProperty('checked', false);
    expect(within(card).getByRole('checkbox', { name: /graphify/ })).toHaveProperty('checked', true);
    fireEvent.click(within(card).getByRole('checkbox', { name: /graphify/ }));
    await waitFor(() => expect(setSessionDefaults).toHaveBeenCalledWith(['plugin:superpowers@official', 'skill:graphify']));
  });
});
