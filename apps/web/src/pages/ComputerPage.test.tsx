// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const runner = {
  id: 'runner-1', name: 'my-mac', lastSeenAt: new Date().toISOString(),
  agents: {}, signIns: [],
  secrets: [] as Secret[],
};
type Secret = { name: string; status: 'set' | 'pending' | 'not_delivered'; source: 'saved' | 'environment'; setBy: string | null; setAt: string | null; usedBy: string[]; deleting: boolean; detail: string | null };
const saved = (name: string, over: Partial<Secret> = {}): Secret => ({ name, status: 'set', source: 'saved', setBy: 'alice', setAt: '2026-11-27T10:00:00.000Z', usedBy: [], deleting: false, detail: null, ...over });
const setSecret = vi.fn(async (_runner: string, name: string, _value: string) => {
  runner.secrets = [...runner.secrets.filter(x => x.name !== name), saved(name, { status: 'pending' })];
});
const deleteSecret = vi.fn(async (_runner: string, name: string) => {
  runner.secrets = runner.secrets.map(x => x.name === name ? { ...x, status: 'pending' as const, deleting: true } : x);
});
const setSessionDefaults = vi.fn(async (off: string[]) => ({ skillsOff: off }));
vi.mock('../lib/api', () => ({
  api: {
    runners: vi.fn(async () => [runner]),
    setSecret: (r: string, n: string, v: string) => setSecret(r, n, v),
    deleteSecret: (r: string, n: string) => deleteSecret(r, n),
    sessionSetup: vi.fn(async () => ({ runners: [{ id: 'mac', name: 'my-mac', lastSeenAt: null, setup: { skills: ['graphify'], plugins: [{ id: 'superpowers@official', name: 'superpowers', skills: 14 }], claudeMd: true } }], defaults: { skillsOff: ['plugin:superpowers@official'] } })),
    setSessionDefaults: (off: string[]) => setSessionDefaults(off),
  },
}));

const { ComputerPage } = await import('./ComputerPage');

afterEach(() => { cleanup(); setSecret.mockClear(); deleteSecret.mockClear(); runner.secrets = []; });

describe('a runner\'s secrets', () => {
  const VALUE = 'figd_typed-once';
  const section = async () => within(await screen.findByRole('region', { name: 'my-mac' })).getByRole('group', { name: 'Secrets on my-mac' });
  const row = (el: HTMLElement, name: string) => within(el).getByText(name).closest('li')!;

  it('lists each secret with dots in place of its value, who set it, the servers using it, and its state', async () => {
    runner.secrets = [
      saved('FIGMA_API_KEY', { usedBy: ['design', 'figma'] }),
      saved('AZURE_PAT', { status: 'pending' }),
      saved('OLD_TOKEN', { status: 'not_delivered', detail: 'the keychain is locked' }),
      saved('GOING', { status: 'pending', deleting: true }),
      { name: 'JIRA_TOKEN', status: 'set', source: 'environment', setBy: null, setAt: null, usedBy: ['jira'], deleting: false, detail: null },
    ];
    render(<ComputerPage pollMs={10_000} />);
    const el = await section();
    const figma = row(el, 'FIGMA_API_KEY');
    expect(figma.textContent).toContain('••••••••');
    expect(figma.textContent).toContain('set by alice');
    expect(figma.textContent).toContain('used by design, figma');
    expect(within(figma).getByRole('button', { name: 'Replace FIGMA_API_KEY' })).toBeTruthy();
    expect(within(figma).getByRole('button', { name: 'Delete FIGMA_API_KEY' })).toBeTruthy();

    expect(row(el, 'AZURE_PAT').textContent).toContain('waiting for the runner');
    expect(row(el, 'AZURE_PAT').textContent).toContain('not used by a server');
    expect(row(el, 'OLD_TOKEN').textContent).toContain('not delivered');
    expect(row(el, 'OLD_TOKEN').textContent).toContain('the keychain is locked');
    expect(row(el, 'GOING').textContent).toContain('waiting for the runner to delete it');

    const env = row(el, 'JIRA_TOKEN');
    expect(env.textContent).toContain('from the runner\'s environment');
    expect(env.textContent).toContain('used by jira');
    expect(within(env).queryByRole('button')).toBeNull();
  });

  it('adds a secret from a name and a password field, cleared on save; the pending row turns to set by itself', async () => {
    render(<ComputerPage pollMs={10} />);
    const el = await section();
    expect(el.textContent).toContain('No secret saved');
    const name = within(el).getByLabelText('Secret name') as HTMLInputElement;
    const value = within(el).getByLabelText('Secret value') as HTMLInputElement;
    expect(value.type).toBe('password');
    expect(value.autocomplete).toBe('new-password');
    expect((within(el).getByRole('button', { name: 'Save secret' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(name, { target: { value: 'FIGMA_API_KEY' } });
    fireEvent.change(value, { target: { value: VALUE } });
    fireEvent.click(within(el).getByRole('button', { name: 'Save secret' }));
    await waitFor(() => expect(setSecret).toHaveBeenCalledWith('runner-1', 'FIGMA_API_KEY', VALUE));
    await waitFor(() => expect(row(el, 'FIGMA_API_KEY').textContent).toContain('waiting for the runner'));
    expect(name.value).toBe('');
    expect(value.value).toBe('');
    expect(document.body.innerHTML).not.toContain(VALUE);

    runner.secrets = [saved('FIGMA_API_KEY')];
    await waitFor(() => expect(row(el, 'FIGMA_API_KEY').textContent).toContain('set by alice'));
  });

  it('Replace asks for the new value only, and a refusal is shown with its code', async () => {
    runner.secrets = [saved('FIGMA_API_KEY')];
    render(<ComputerPage pollMs={10_000} />);
    const el = await section();
    fireEvent.click(within(el).getByRole('button', { name: 'Replace FIGMA_API_KEY' }));
    const value = within(el).getByLabelText('New value for FIGMA_API_KEY') as HTMLInputElement;
    expect(value.type).toBe('password');
    fireEvent.change(value, { target: { value: VALUE } });
    setSecret.mockRejectedValueOnce(Object.assign(new Error('a secret is at most 2000 bytes'), { code: 'secret_too_long' }));
    fireEvent.click(within(el).getByRole('button', { name: 'Save' }));
    expect((await within(el).findByRole('alert')).textContent).toContain('secret_too_long');
    fireEvent.click(within(el).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(setSecret).toHaveBeenCalledTimes(2));
    expect(setSecret).toHaveBeenLastCalledWith('runner-1', 'FIGMA_API_KEY', VALUE);
    await waitFor(() => expect(within(el).queryByLabelText('New value for FIGMA_API_KEY')).toBeNull());
  });

  it('Delete opens a confirm box naming the servers that use the secret', async () => {
    runner.secrets = [saved('FIGMA_API_KEY', { usedBy: ['design', 'figma'] }), saved('SPARE')];
    render(<ComputerPage pollMs={10_000} />);
    const el = await section();
    fireEvent.click(within(el).getByRole('button', { name: 'Delete FIGMA_API_KEY' }));
    let dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Delete FIGMA_API_KEY from my-mac?');
    expect(dialog.textContent).toMatch(/design and figma use it/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteSecret).not.toHaveBeenCalled();

    fireEvent.click(within(el).getByRole('button', { name: 'Delete SPARE' }));
    dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('No added server uses it.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete secret' }));
    await waitFor(() => expect(deleteSecret).toHaveBeenCalledWith('runner-1', 'SPARE'));
    await waitFor(() => expect(row(el, 'SPARE').textContent).toContain('waiting for the runner to delete it'));
  });
});

describe('new sessions', () => {
  it('lists what new sessions turn off, and changes it (board 39)', async () => {
    render(<ComputerPage pollMs={10_000} />);
    const card = await screen.findByRole('group', { name: 'Skills' });
    expect(within(card).getByRole('checkbox', { name: /superpowers/ })).toHaveProperty('checked', false);
    expect(within(card).getByRole('checkbox', { name: /graphify/ })).toHaveProperty('checked', true);
    fireEvent.click(within(card).getByRole('checkbox', { name: /graphify/ }));
    await waitFor(() => expect(setSessionDefaults).toHaveBeenCalledWith(['plugin:superpowers@official', 'skill:graphify']));
  });
});
