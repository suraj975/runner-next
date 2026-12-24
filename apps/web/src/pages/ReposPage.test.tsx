// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';

const profile = {
  path: '/Users/me/Admin-App', defaultBase: 'develop', setup: ['pnpm install --frozen-lockfile'], verify: [{ name: 'lint', command: 'pnpm type-check' }],
  network: { allowedDomains: ['registry.npmjs.org'] }, instructionFiles: ['CLAUDE.md', 'AGENTS.md'], repoSkills: [], skillTemplate: 'team',
  environments: [
    { name: 'UAT', browserCheck: undefined as string | undefined, apps: [
      { name: 'admin', command: 'pnpm admin:uat', port: 5055, path: '/', startTimeoutSeconds: 180, changedPaths: ['apps/admin-portal/'] },
      { name: 'portal', command: 'pnpm portal:uat', port: 5056, path: '/en', startTimeoutSeconds: 180, changedPaths: [] },
    ], sites: [] as Array<{ name: string; url: string; signIn: boolean }> },
    { name: 'Dev', browserCheck: undefined as string | undefined, apps: [{ name: 'admin', command: 'pnpm admin:dev', port: 5055, path: '/', startTimeoutSeconds: 180, changedPaths: [] }], sites: [] as Array<{ name: string; url: string; signIn: boolean }> },
  ],
  defaultEnvironment: 'UAT', browserCheck: { tool: 'playwright', onFail: 'report', maxFixRounds: 2 },
};
const updateRepo = vi.fn(async (_id: string, _body: unknown) => ({}));
const createRepo = vi.fn(async (_body: unknown) => ({}));
vi.mock('../lib/api', () => ({
  api: {
    repos: vi.fn(async () => [{ id: 'admin-app', name: 'Admin-App', profileRevision: 1, profile }]),
    skills: vi.fn(async () => ({ phases: [], library: [], runners: [], effective: [
      { name: 'tdd', description: 'd', phases: ['implementation'], default: true, content: '', path: 'p', source: 'bundled' },
      { name: 'frontend-quality', description: 'd', phases: ['review'], default: false, content: '', path: 'p', source: 'library' },
      { name: 'other', description: 'd', phases: ['review'], default: true, content: '', path: 'p', source: 'library' },
    ] })),
    skillTemplates: vi.fn(async () => [
      { name: 'team', title: 'Team workflow', description: '', skills: ['tdd', 'frontend-quality'], source: 'shipped' },
      { name: 'starter', title: 'Starter', description: '', skills: [], source: 'shipped' },
    ]),
    allowedDomains: vi.fn(async () => ({
      shared: [{ host: 'pkgs.dev.azure.com', addedBy: 'alice', addedAt: '2026-11-28T09:00:00.000Z' }, { host: 'nodejs.org', addedBy: 'alice', addedAt: '2026-11-28T09:00:00.000Z' }],
      repos: [{ repoId: 'admin-app', hosts: ['registry.npmjs.org'] }],
    })),
    models: vi.fn(async () => { throw new Error('no runner'); }),
    updateRepo: (id: string, b: unknown) => updateRepo(id, b),
    createRepo: (b: unknown) => createRepo(b),
  },
}));

const { ReposPage } = await import('./ReposPage');
afterEach(() => { cleanup(); updateRepo.mockClear(); createRepo.mockClear(); });

describe('Repos', () => {
  it('each repo shows its environments, the default marked, and its skill template', async () => {
    render(<ReposPage />);
    const card = await screen.findByRole('article', { name: 'Admin-App' });
    const envs = within(card).getByRole('table', { name: 'Environments' });
    const rows = within(envs).getAllByRole('row');
    expect(rows.map(r => r.textContent)).toEqual(['UATdefaultadminpnpm admin:uatlocalhost:5055', 'portalpnpm portal:uatlocalhost:5056/en', 'Devadminpnpm admin:devlocalhost:5055']);
    expect(card.textContent).toContain('Team workflow');
  });

  it('each repo shows the domains its jobs may reach, how many come from all repos, and where to change them', async () => {
    render(<ReposPage />);
    const card = await screen.findByRole('article', { name: 'Admin-App' });
    const access = await within(card).findByRole('group', { name: 'Allowed domains of Admin-App' });
    await waitFor(() => expect(within(access).getAllByRole('listitem').map(c => c.textContent)).toEqual(['pkgs.dev.azure.com', 'nodejs.org', 'registry.npmjs.org']));
    expect(access.textContent).toContain('3 domains: 2 allowed in all repos, 1 only here.');
    expect(within(access).getByRole('link', { name: 'Edit in Settings' }).getAttribute('href')).toBe('#/settings/access');

    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    const block = within(screen.getByRole('region', { name: 'Edit admin-app' })).getByRole('group', { name: 'Access' });
    expect(block.textContent).toMatch(/This repo's own allowed domains: registry\.npmjs\.org/);
    expect(within(block).getByRole('link', { name: 'Edit in Settings' })).toBeTruthy();
  });

  it('edits environments in a form; other profile fields are kept as they were', async () => {
    render(<ReposPage />);
    fireEvent.click(within(await screen.findByRole('article', { name: 'Admin-App' })).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('region', { name: 'Edit admin-app' });
    const envs = within(form).getByRole('group', { name: 'Environments' });
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Start command of Dev admin' }), { target: { value: 'pnpm admin:dev --turbo' } });
    expect((within(envs).getByRole('textbox', { name: 'Changed paths of UAT admin' }) as HTMLInputElement).value).toBe('apps/admin-portal/');
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Changed paths of UAT portal' }), { target: { value: 'apps/customer-portal/, packages/portal-ui/' } });
    fireEvent.click(within(envs).getByRole('button', { name: 'Add app to Dev' }));
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Name of app 2 of Dev' }), { target: { value: 'gov' } });
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Start command of Dev gov' }), { target: { value: 'pnpm gov:dev' } });
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Port of Dev gov' }), { target: { value: '5054' } });
    fireEvent.click(within(envs).getByRole('button', { name: 'Remove portal from UAT' }));
    fireEvent.click(within(envs).getByRole('button', { name: 'Add app to UAT' }));
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Name of app 2 of UAT' }), { target: { value: 'portal' } });
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Start command of UAT portal' }), { target: { value: 'pnpm portal:uat' } });
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Changed paths of UAT portal' }), { target: { value: 'apps/customer-portal/, packages/portal-ui/' } });
    fireEvent.change(within(within(form).getByRole('group', { name: 'Defaults for new jobs' })).getByRole('combobox', { name: 'Environment' }), { target: { value: 'Dev' } });
    fireEvent.click(within(envs).getByRole('button', { name: '+ Add environment' }));
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Name of environment 3' }), { target: { value: 'Staging' } });
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Start command of Staging app' }), { target: { value: 'pnpm admin:staging' } });
    fireEvent.change(within(form).getByRole('combobox', { name: 'Skill template' }), { target: { value: 'starter' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save revision' }));
    await waitFor(() => expect(updateRepo).toHaveBeenCalled());
    const [id, body] = updateRepo.mock.calls[0]! as [string, { profile: Record<string, unknown> }];
    expect(id).toBe('admin-app');
    expect(body.profile).toMatchObject({
      network: { allowedDomains: ['registry.npmjs.org'] }, defaultEnvironment: 'Dev', skillTemplate: 'starter',
      environments: [
        { name: 'UAT', apps: [
          { name: 'admin', command: 'pnpm admin:uat', port: 5055, changedPaths: ['apps/admin-portal/'] },
          { name: 'portal', command: 'pnpm portal:uat', port: 5056, path: '/', changedPaths: ['apps/customer-portal/', 'packages/portal-ui/'] },
        ] },
        { name: 'Dev', apps: [{ name: 'admin', command: 'pnpm admin:dev --turbo', port: 5055 }, { name: 'gov', command: 'pnpm gov:dev', port: 5054, changedPaths: [] }] },
        { name: 'Staging', apps: [{ name: 'app', command: 'pnpm admin:staging', port: 3000, path: '/', changedPaths: [] }] },
      ],
    });
  });

  it('sets the defaults for new jobs: agent, review agent, autopilot and subagents, beside the pipeline, environment and skill template', async () => {
    render(<ReposPage />);
    const card = await screen.findByRole('article', { name: 'Admin-App' });
    expect(card.textContent).toMatch(/New jobs.*Claude · Sonnet.*autopilot off/);
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('region', { name: 'Edit admin-app' });
    const block = within(form).getByRole('group', { name: 'Defaults for new jobs' });
    expect(within(block).getByRole('combobox', { name: 'Skill template' })).toBeTruthy();
    expect((within(block).getByRole('combobox', { name: 'Environment' }) as HTMLSelectElement).value).toBe('UAT');
    fireEvent.keyDown(within(block).getByRole('button', { name: 'Default agent' }), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Opus 5\.6/ }));
    fireEvent.keyDown(within(block).getByRole('button', { name: 'Default review agent' }), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitemradio', { name: /GPT-6\.2 Sol/ }));
    fireEvent.click(within(block).getByRole('switch', { name: /^Autopilot/ }));
    fireEvent.click(within(block).getByRole('switch', { name: /^Subagents/ }));
    fireEvent.click(within(form).getByRole('button', { name: 'Save revision' }));
    await waitFor(() => expect(updateRepo).toHaveBeenCalled());
    expect((updateRepo.mock.calls[0]![1] as { profile: unknown }).profile).toMatchObject({
      jobDefaults: { agent: 'claude:opus', review: 'codex:gpt-6.2-sol', autopilot: true, subagents: true },
    });
  });

  it('sets the default pipeline and what a failed browser check does', async () => {
    render(<ReposPage />);
    const card = await screen.findByRole('article', { name: 'Admin-App' });
    expect(card.textContent).toMatch(/Browser check.*shown at the push approval/);
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('region', { name: 'Edit admin-app' });
    const block = within(form).getByRole('group', { name: 'Browser check' });
    expect((within(block).getByRole('spinbutton', { name: 'Fix rounds' }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(within(within(form).getByRole('group', { name: 'Defaults for new jobs' })).getByRole('combobox', { name: 'Pipeline' }), { target: { value: 'standard-ui' } });
    fireEvent.change(within(block).getByRole('combobox', { name: 'Browser' }), { target: { value: 'chrome-devtools' } });
    fireEvent.change(within(block).getByRole('combobox', { name: 'When a criterion fails' }), { target: { value: 'fix' } });
    fireEvent.change(within(block).getByRole('spinbutton', { name: 'Fix rounds' }), { target: { value: '3' } });
    expect((within(block).getByRole('combobox', { name: 'After a change, check' }) as HTMLSelectElement).value).toBe('changed');
    fireEvent.change(within(block).getByRole('combobox', { name: 'After a change, check' }), { target: { value: 'all' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save revision' }));
    await waitFor(() => expect(updateRepo).toHaveBeenCalled());
    expect((updateRepo.mock.calls[0]![1] as { profile: unknown }).profile).toMatchObject({
      defaultTemplate: 'standard-ui', browserCheck: { tool: 'chrome-devtools', onFail: 'fix', maxFixRounds: 3, everyRound: 'all' }, skillTemplate: 'team',
    });
  });

  it('switches the template\'s skills on or off for this project, with a tick each', async () => {
    render(<ReposPage />);
    fireEvent.click(within(await screen.findByRole('article', { name: 'Admin-App' })).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('region', { name: 'Edit admin-app' });
    const ticks = await within(form).findByRole('group', { name: 'Skills on this project' });
    expect(within(ticks).getAllByRole('checkbox').map(c => [(c as HTMLInputElement).getAttribute('aria-label'), (c as HTMLInputElement).checked]))
      .toEqual([['Use tdd on this project', true], ['Use frontend-quality on this project', false]]);
    fireEvent.click(within(ticks).getByRole('checkbox', { name: 'Use tdd on this project' }));
    fireEvent.click(within(ticks).getByRole('checkbox', { name: 'Use frontend-quality on this project' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Save revision' }));
    await waitFor(() => expect(updateRepo).toHaveBeenCalled());
    expect((updateRepo.mock.calls[0]![1] as { profile: { skillSwitches: unknown } }).profile.skillSwitches).toEqual({ tdd: false, 'frontend-quality': true });
  });

  it('the JSON tab shows the same draft, and an edit there comes back to the form', async () => {
    render(<ReposPage />);
    fireEvent.click(within(await screen.findByRole('article', { name: 'Admin-App' })).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('region', { name: 'Edit admin-app' });
    fireEvent.click(within(form).getByRole('tab', { name: 'JSON' }));
    const json = within(form).getByRole('textbox', { name: 'Repo profile' }) as HTMLTextAreaElement;
    expect(JSON.parse(json.value).profile.defaultBase).toBe('develop');
    fireEvent.change(json, { target: { value: json.value.replace('"develop"', '"release/29"') } });
    fireEvent.click(within(form).getByRole('tab', { name: 'Form' }));
    expect((within(form).getByRole('textbox', { name: 'Default branch' }) as HTMLInputElement).value).toBe('release/29');
  });

  it('each environment says how its browser check runs: Automatic, or In my Chrome', async () => {
    render(<ReposPage />);
    const card = await screen.findByRole('article', { name: 'Admin-App' });
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    const envs = within(screen.getByRole('region', { name: 'Edit admin-app' })).getByRole('group', { name: 'Environments' });
    const uat = within(envs).getByRole('combobox', { name: 'Browser check of UAT' }) as HTMLSelectElement;
    expect(uat.value).toBe('automatic');
    expect([...uat.options].map(o => o.textContent)).toEqual(['Automatic', 'In my Chrome']);
    fireEvent.change(uat, { target: { value: 'operator' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));
    await waitFor(() => expect(updateRepo).toHaveBeenCalled());
    const [, body] = updateRepo.mock.calls[0]! as [string, { profile: { environments: Array<{ name: string; browserCheck?: string }> } }];
    expect(body.profile.environments.map(e => [e.name, e.browserCheck])).toEqual([['UAT', 'operator'], ['Dev', undefined]]);
  });

  it('a repo\'s card marks the environments checked in the operator\'s Chrome', async () => {
    profile.environments[0]!.browserCheck = 'operator';
    render(<ReposPage />);
    const card = await screen.findByRole('article', { name: 'Admin-App' });
    const rows = within(within(card).getByRole('table', { name: 'Environments' })).getAllByRole('row');
    expect(rows[0]!.textContent).toBe('UATdefaultchecked in my Chromeadminpnpm admin:uatlocalhost:5055');
    expect(rows[2]!.textContent).toBe('Devadminpnpm admin:devlocalhost:5055');
    delete profile.environments[0]!.browserCheck;
  });

  it('a repo\'s card lists each environment\'s sites after its apps, and which need sign-in', async () => {
    profile.environments[0]!.sites = [{ name: 'Admin', url: 'https://uat-admin.example.com', signIn: true }, { name: 'API', url: 'https://uat-api.example.com/v1', signIn: false }];
    render(<ReposPage />);
    const card = await screen.findByRole('article', { name: 'Admin-App' });
    const rows = within(within(card).getByRole('table', { name: 'Environments' })).getAllByRole('row');
    expect(rows.map(r => r.textContent)).toEqual([
      'UATdefaultadminpnpm admin:uatlocalhost:5055', 'portalpnpm portal:uatlocalhost:5056/en',
      'Adminsitehttps://uat-admin.example.comneeds sign-in', 'APIsitehttps://uat-api.example.com/v1',
      'Devadminpnpm admin:devlocalhost:5055',
    ]);
    expect(within(card).getByRole('link', { name: 'https://uat-admin.example.com' }).getAttribute('href')).toBe('https://uat-admin.example.com');
    profile.environments[0]!.sites = [];
  });

  it('in the desktop app a site opens in the app browser and the path is chosen from a folder dialog; a web browser has neither (plan 53)', async () => {
    profile.environments[0]!.sites = [{ name: 'Admin', url: 'https://uat-admin.example.com', signIn: true }];
    const first = render(<ReposPage />);
    const plain = await screen.findByRole('article', { name: 'Admin-App' });
    expect(within(plain).queryByRole('button', { name: 'Open Admin in the app browser' })).toBeNull();
    fireEvent.click(within(plain).getByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('button', { name: 'Choose folder…' })).toBeNull();
    first.unmount();

    const openInAppBrowser = vi.fn(async () => true);
    const pickFolder = vi.fn(async (): Promise<string | null> => '/Users/me/src/other-app');
    (window as unknown as { runnerDesktop?: unknown }).runnerDesktop = { openInAppBrowser, pickFolder, setWaiting: vi.fn(), show: vi.fn() };
    try {
      render(<ReposPage />);
      const card = await screen.findByRole('article', { name: 'Admin-App' });
      fireEvent.click(within(card).getByRole('button', { name: 'Open Admin in the app browser' }));
      expect(openInAppBrowser).toHaveBeenCalledWith('https://uat-admin.example.com');
      fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
      const form = screen.getByRole('region', { name: 'Edit admin-app' });
      fireEvent.click(within(form).getByRole('button', { name: 'Choose folder…' }));
      await waitFor(() => expect((within(form).getByRole('textbox', { name: 'Path' }) as HTMLInputElement).value).toBe('/Users/me/src/other-app'));
      // Closing the dialog without a choice keeps what was there.
      pickFolder.mockResolvedValueOnce(null);
      fireEvent.click(within(form).getByRole('button', { name: 'Choose folder…' }));
      await waitFor(() => expect(pickFolder).toHaveBeenCalledTimes(2));
      expect((within(form).getByRole('textbox', { name: 'Path' }) as HTMLInputElement).value).toBe('/Users/me/src/other-app');
    } finally {
      delete (window as unknown as { runnerDesktop?: unknown }).runnerDesktop;
      profile.environments[0]!.sites = [];
    }
  });

  it('adds sites to an environment, and an environment with a site may have no app', async () => {
    render(<ReposPage />);
    fireEvent.click(within(await screen.findByRole('article', { name: 'Admin-App' })).getByRole('button', { name: 'Edit' }));
    const envs = within(screen.getByRole('region', { name: 'Edit admin-app' })).getByRole('group', { name: 'Environments' });
    expect((within(envs).getByRole('button', { name: 'Remove admin from Dev' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(envs).getByRole('button', { name: 'Add site to Dev' }));
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Name of site 1 of Dev' }), { target: { value: 'Admin' } });
    fireEvent.change(within(envs).getByRole('textbox', { name: 'Address of Dev Admin' }), { target: { value: 'https://dev-admin.example.com' } });
    fireEvent.click(within(envs).getByRole('checkbox', { name: 'Dev Admin needs sign-in' }));
    fireEvent.click(within(envs).getByRole('button', { name: 'Remove admin from Dev' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));
    await waitFor(() => expect(updateRepo).toHaveBeenCalled());
    const [, body] = updateRepo.mock.calls[0]! as [string, { profile: { environments: Array<{ name: string; apps: unknown[]; sites: unknown[] }> } }];
    expect(body.profile.environments[1]).toMatchObject({ name: 'Dev', apps: [], sites: [{ name: 'Admin', url: 'https://dev-admin.example.com', signIn: true }] });
  });
});
