// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

type Desktop = { open: boolean; atSignIn: boolean | null } | null;
let runners: Array<{ id: string; name: string; desktop: Desktop }>;
const desktopRequest = vi.fn(async (runnerId: string, ask: { kind: string; on?: boolean }) => {
  const r = runners.find(x => x.id === runnerId)!;
  if (ask.kind === 'open') r.desktop = { ...r.desktop!, open: true };
  else r.desktop = { ...r.desktop!, atSignIn: ask.on! };
  return 'req1';
});
vi.mock('../lib/api', () => ({
  api: {
    runners: vi.fn(async () => structuredClone(runners).map(r => ({ ...r, lastSeenAt: null, agents: {}, signIns: [], secrets: [] }))),
    desktopRequest: (id: string, ask: { kind: string; on?: boolean }) => desktopRequest(id, ask),
    desktopRequestState: vi.fn(async () => ({ status: 'done', result: {} })),
  },
}));

const { DesktopAppCard, DesktopClosedNote } = await import('./DesktopApp');

beforeEach(() => {
  runners = [{ id: 'mac', name: 'my-mac', desktop: { open: false, atSignIn: true } }, { id: 'linux', name: 'build-box', desktop: null }];
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('the desktop app on the board (board 42)', () => {
  it('Settings shows it closed with a button that opens it on the runner, then shows it open', async () => {
    render(<DesktopAppCard />);
    expect(await screen.findByText(/Closed · checks run in your Chrome/)).toBeTruthy();
    expect(screen.queryByText(/build-box/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open the desktop app' }));
    await waitFor(() => expect(desktopRequest).toHaveBeenCalledWith('mac', { kind: 'open' }));
    expect(await screen.findByText(/Open · checks run in the app browser/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open the desktop app' })).toBeNull();
  });

  it('switches opening at sign-in, and hides the switch where there is none', async () => {
    render(<DesktopAppCard />);
    const box = await screen.findByRole('checkbox', { name: 'Open it when I sign in to this computer' }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect(desktopRequest).toHaveBeenCalledWith('mac', { kind: 'atSignIn', on: false }));
    await waitFor(() => expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false));

    cleanup();
    runners = [{ id: 'win', name: 'pc', desktop: { open: true, atSignIn: null } }];
    render(<DesktopAppCard />);
    expect(await screen.findByText(/Open · checks run in the app browser/)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('is left out when no runner can open the app', async () => {
    runners = [{ id: 'linux', name: 'build-box', desktop: null }];
    const { container } = render(<DesktopAppCard />);
    await waitFor(() => expect(container.textContent).toBe(''));
  });

  it('a job says the check will run in Chrome while the app is closed, with the same button', async () => {
    render(<DesktopClosedNote runnerId="mac" />);
    expect(await screen.findByText(/the desktop app is closed/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open the desktop app' }));
    await waitFor(() => expect(desktopRequest).toHaveBeenCalledWith('mac', { kind: 'open' }));
    await waitFor(() => expect(screen.queryByText(/the desktop app is closed/)).toBeNull());
  });

  it('a job with no runner yet uses the only runner that has the app; none when it is open', async () => {
    render(<DesktopClosedNote runnerId={null} />);
    expect(await screen.findByText(/the desktop app is closed/)).toBeTruthy();
    cleanup();
    runners[0]!.desktop = { open: true, atSignIn: true };
    const { container } = render(<DesktopClosedNote runnerId={null} />);
    await new Promise(r => setTimeout(r, 20));
    expect(container.textContent).toBe('');
  });
});
