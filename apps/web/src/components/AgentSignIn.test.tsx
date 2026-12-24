// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { RunnerView, SignIn } from '../lib/api';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

let current: SignIn;
const startSignIn = vi.fn(async (_r: string, provider: 'claude' | 'codex') => {
  current = { id: 's1', runnerId: 'runner-1', provider, status: 'pending', url: null, userCode: null, needsCode: false, detail: null } as SignIn;
  return current;
});
const sendSignInCode = vi.fn(async (_id: string, _code: string) => current);
vi.mock('../lib/api', () => ({
  api: {
    startSignIn: (r: string, p: 'claude' | 'codex') => startSignIn(r, p),
    signIn: vi.fn(async () => current),
    sendSignInCode: (id: string, code: string) => sendSignInCode(id, code),
    cancelSignIn: vi.fn(async () => ({ ...current, status: 'cancelled' })),
  },
}));

const { AgentSignIn } = await import('./AgentSignIn');

const runner = (over: Partial<RunnerView> = {}) => ({
  id: 'runner-1', name: 'my-mac', lastSeenAt: null, secrets: [], signIns: [],
  agents: { claude: { signedIn: false, detail: 'Not logged in' }, codex: { signedIn: true, detail: 'Signed in' } }, ...over,
}) as unknown as RunnerView;
const show = (provider: 'claude' | 'codex', runners = [runner()]) => render(<AgentSignIn provider={provider} runners={runners} onChanged={() => {}} pollMs={10} />);

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('signing an agent in (plan 74: on Models and sign-in)', () => {
  it('says whether the agent is signed in, and names the computer only when there are several', () => {
    show('claude');
    expect(screen.getByText('Not signed in')).toBeTruthy();
    expect(screen.queryByText('my-mac')).toBeNull();
    cleanup();
    show('claude', [runner(), runner({ id: 'runner-2', name: 'office', agents: { claude: { signedIn: true, detail: '' } } } as Partial<RunnerView>)]);
    expect(screen.getByRole('group', { name: 'Claude on my-mac' }).textContent).toContain('Not signed in');
    expect(screen.getByRole('group', { name: 'Claude on office' }).textContent).toContain('Signed in');
  });

  it('says so when no runner has connected yet', () => {
    show('claude', []);
    expect(screen.getByText('No runner has connected yet')).toBeTruthy();
  });

  it('says why an agent\'s jobs run with the network off, and nothing when its check passed', () => {
    const agents = (network: { ok: boolean; detail: string }) => ({ agents: { codex: { signedIn: true, detail: '', network } } }) as unknown as Partial<RunnerView>;
    show('codex', [runner(agents({ ok: false, detail: 'Codex reached a host that is not on the list' }))]);
    expect(screen.getByRole('status').textContent).toBe('Codex jobs on this runner run with the network off, whatever domains are allowed: Codex reached a host that is not on the list');
    cleanup();
    show('codex', [runner(agents({ ok: true, detail: '' }))]);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('signs Codex in with the device page and one-time code the runner reports', async () => {
    show('codex');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again to Codex' }));
    await waitFor(() => expect(startSignIn).toHaveBeenCalledWith('runner-1', 'codex'));
    current = { ...current, status: 'waiting', url: 'https://auth.openai.com/codex/device', userCode: '1C6B-MPZBF' };
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText('1C6B-MPZBF')).toBeTruthy());
    expect(within(dialog).getByRole('link', { name: /auth\.openai\.com/ }).getAttribute('href')).toBe('https://auth.openai.com/codex/device');
    current = { ...current, status: 'succeeded', url: null, userCode: null, detail: 'Successfully logged in' };
    await waitFor(() => expect(within(dialog).getByText(/Signed in/)).toBeTruthy());
  });

  it('signs Claude in: the person pastes the code the sign-in page gives', async () => {
    show('claude');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Claude' }));
    await waitFor(() => expect(startSignIn).toHaveBeenCalledWith('runner-1', 'claude'));
    current = { ...current, status: 'waiting', url: 'https://claude.ai/oauth/authorize?x', needsCode: true };
    const dialog = await screen.findByRole('dialog');
    const input = await within(dialog).findByLabelText('Code from the sign-in page');
    fireEvent.change(input, { target: { value: 'abc#123' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send code' }));
    await waitFor(() => expect(sendSignInCode).toHaveBeenCalledWith('s1', 'abc#123'));
  });
});
