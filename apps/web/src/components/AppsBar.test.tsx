// @vitest-environment jsdom
import { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import type { Environment, JobState, Preview } from '@runner-next/core';
import type { Command } from '../lib/api';
import { AppsBar, useCheckWhenUp } from './AppsBar';

// Radix positions popovers with ResizeObserver, which jsdom does not have.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

afterEach(() => { cleanup(); vi.useRealTimers(); });

const app = (name: string, port: number, changedPaths: string[] = []) => ({ name, command: `pnpm ${name}:uat`, port, path: '/', startTimeoutSeconds: 120, changedPaths });
const one: Environment = { name: 'UAT', apps: [app('admin', 5055)], sites: [], browserCheck: 'automatic' };
const three: Environment = { name: 'Dev', apps: [app('admin', 5055, ['apps/admin-portal/']), app('portal', 5056, ['apps/customer-portal/']), app('gov', 5054, ['apps/gov-portal/'])], sites: [], browserCheck: 'automatic' };
const ready = (port: number): Preview => ({ status: 'ready', url: `http://localhost:${port}/`, detail: null });
const starting: Preview = { status: 'starting', url: null, detail: null };
const failed = (detail: string, holder?: Preview['holder']): Preview => ({ status: 'failed', url: null, detail, ...(holder ? { holder } : {}) });
const adminOnly = ['apps/admin-portal/src/a.ts'];
const adminAndPortal = ['apps/admin-portal/src/a.ts', 'apps/customer-portal/b.ts', 'README.md'];

type Props = Parameters<typeof AppsBar>[0];
type Over = Partial<Omit<Props, 'check' | 'send'>> & { serverFails?: string[] };

/**
 * The bar as the job page holds it: the Run and check intent lives in the page's hook, and each command the bar sends
 * comes back as the job's new previews, as the server would answer.
 */
function Page({ sent, serverFails = [], ...over }: Over & { sent: Command[] }) {
  const [previews, setPreviews] = useState<JobState['previews']>(over.previews ?? {});
  const send = async (c: Command) => {
    sent.push(c);
    if (c.type === 'previewStart') setPreviews(p => ({ ...p, [c.app]: serverFails.includes(c.app) ? failed('exited: exit 1') : starting }));
    if (c.type === 'previewStop') setPreviews(p => Object.fromEntries(Object.entries(p).filter(([name]) => name !== c.app)));
  };
  const canCheck = over.canCheck ?? true;
  const check = useCheckWhenUp(previews, canCheck, () => { void send({ type: 'attach', purpose: 'ui_check' }); });
  return (
    <>
      <AppsBar environment={three} changedFiles={adminOnly} canStart canStop={Object.keys(previews).length > 0} jobs={[]} {...over} canCheck={canCheck} previews={previews} check={check} send={send} />
      <button onClick={() => setPreviews(p => Object.fromEntries(Object.entries(p).map(([name, v]) => [name, v.status === 'starting' ? ready(three.apps.find(a => a.name === name)?.port ?? 1) : v])))}>the apps come up</button>
      <button onClick={() => setPreviews(p => ({ ...p, portal: failed('start_timeout: port 5056 did not answer within 120s') }))}>portal fails</button>
    </>
  );
}

function bar(over: Over = {}) {
  const sent: Command[] = [];
  const view = render(<Page sent={sent} {...over} />);
  return { sent, ...view, region: within(screen.getByRole('region', { name: 'Apps' })) };
}

const chip = (name: string) => within(screen.getByRole('list', { name: 'Apps of this job' })).getByRole('listitem', { name });
const chips = () => within(screen.getByRole('list', { name: 'Apps of this job' })).getAllByRole('listitem').map(li => li.getAttribute('aria-label'));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).toBeNull();
const openMenu = async () => {
  fireEvent.click(button('More for the apps'));
  return within(await screen.findByRole('menu', { name: 'More for the apps' }));
};

describe('AppsBar', () => {
  it('on a job that waits for its own Chrome check, Run and check in Chrome asks the runner and starts nothing from the page', () => {
    let asked = 0;
    const { sent } = bar({ onRunAndCheck: () => { asked++; } });
    fireEvent.click(button('Run and check in Chrome'));
    expect(asked).toBe(1);
    expect(sent).toEqual([]);
  });

  describe('one changed app', () => {
    it('stopped: "Try it on", the app\'s chip marked changed, Run and check in Chrome and Just run', () => {
      const { region } = bar();
      expect(region.getByText('Try it on Dev')).toBeTruthy();
      expect(chips()).toEqual(['admin']);
      expect(chip('admin').textContent).toBe('adminchanged');
      expect(button('Run and check in Chrome')).toBeTruthy();
      expect(button('Just run')).toBeTruthy();
      noButton('Stop');
      noButton(/Check .*in Chrome$/);
    });

    it('starting: the seconds so far, Stop, and neither run button', () => {
      vi.useFakeTimers();
      const { region } = bar({ previews: { admin: starting } });
      expect(chip('admin').textContent).toBe('adminstarting 0s');
      act(() => { vi.advanceTimersByTime(3000); });
      expect(chip('admin').textContent).toBe('adminstarting 3s');
      expect(region.getByText('Try it on Dev')).toBeTruthy();
      expect(button('Stop')).toBeTruthy();
      noButton('Run and check in Chrome');
      noButton('Just run');
      expect(region.queryByText('The check opens when the app is up')).toBeNull();
    });

    it('running: "Running on", the chip is a link to the app with its address and Open, Check in Chrome and Stop', () => {
      const { region, sent } = bar({ previews: { admin: ready(5055) } });
      expect(region.getByText('Running on Dev')).toBeTruthy();
      const link = within(chip('admin')).getByRole('link');
      expect(link.getAttribute('href')).toBe('http://localhost:5055/');
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.textContent).toBe('adminlocalhost:5055Open');
      fireEvent.click(button('Check in Chrome'));
      expect(sent).toEqual([{ type: 'attach', purpose: 'ui_check' }]);
      expect(button('Stop')).toBeTruthy();
      noButton('Just run');
    });

    it('in the desktop app a running app also opens in the app browser; in a web browser there is no such button (plan 53)', async () => {
      const first = bar({ previews: { admin: ready(5055) } });
      noButton('Open admin in the app browser');
      first.unmount();
      const openInAppBrowser = vi.fn(async () => true);
      (window as unknown as { runnerDesktop?: unknown }).runnerDesktop = { openInAppBrowser, pickFolder: vi.fn(), setWaiting: vi.fn(), show: vi.fn() };
      try {
        bar({ previews: { admin: ready(5055) } });
        expect(within(chip('admin')).getByRole('link').getAttribute('href')).toBe('http://localhost:5055/');
        fireEvent.click(within(chip('admin')).getByRole('button', { name: 'Open admin in the app browser' }));
        expect(openInAppBrowser).toHaveBeenCalledWith('http://localhost:5055/');
        // The check runs in the app browser there, so the button says so.
        expect(button('Check in the app browser')).toBeTruthy();
        noButton('Check in Chrome');
      } finally {
        delete (window as unknown as { runnerDesktop?: unknown }).runnerDesktop;
      }
    });

    it('failed: a red chip with a short reason, and the run buttons again', () => {
      bar({ previews: { admin: failed('exited: exit 1\nError: missing .env') } });
      expect(chip('admin').textContent).toBe('adminstopped early');
      expect(chip('admin').className).toContain('rose');
      expect(button('Run and check in Chrome')).toBeTruthy();
    });

    it('a repository with one app shows the same bar with one chip', () => {
      const { region } = bar({ environment: one, changedFiles: ['src/a.ts'] });
      expect(region.getByText('Try it on UAT')).toBeTruthy();
      expect(chips()).toEqual(['admin']);
      expect(chip('admin').textContent).toBe('adminchanged');
      noButton(/^\+ /);
      expect(button('Run and check in Chrome')).toBeTruthy();
    });

    it('a job with no change yet shows the first app, not marked changed', () => {
      bar({ changedFiles: [] });
      expect(chip('admin').textContent).toBe('admin');
    });
  });

  describe('two changed apps', () => {
    it('stopped: a chip each in the environment\'s order, the third app as "+ gov"', () => {
      bar({ changedFiles: adminAndPortal });
      expect(chips()).toEqual(['admin', 'portal']);
      expect(chip('portal').textContent).toBe('portalchanged');
      expect(button('+ gov')).toBeTruthy();
    });

    it('Just run starts both and opens nothing', async () => {
      const { sent } = bar({ changedFiles: adminAndPortal });
      fireEvent.click(button('Just run'));
      await waitFor(() => expect(sent).toEqual([{ type: 'previewStart', app: 'admin' }, { type: 'previewStart', app: 'portal' }]));
      fireEvent.click(button('the apps come up'));
      await screen.findByRole('button', { name: 'Check both in Chrome' });
      expect(sent).toHaveLength(2);
    });

    it('running: Check both in Chrome, and Check all in Chrome for more', () => {
      const { rerender, sent } = bar({ changedFiles: adminAndPortal, previews: { admin: ready(5055), portal: ready(5056) } });
      expect(button('Check both in Chrome')).toBeTruthy();
      rerender(<Page sent={sent} changedFiles={adminAndPortal} previews={{ admin: ready(5055), portal: ready(5056), gov: ready(5054) }} key="three" />);
      expect(button('Check all in Chrome')).toBeTruthy();
      expect(chips()).toEqual(['admin', 'portal', 'gov']);
    });

    it('one running and one starting: still starting, with Stop for both', async () => {
      const { sent } = bar({ changedFiles: adminAndPortal, previews: { admin: ready(5055), portal: starting } });
      noButton(/Check .*in Chrome$/);
      fireEvent.click(button('Stop'));
      await waitFor(() => expect(sent).toEqual([{ type: 'previewStop', app: 'admin' }, { type: 'previewStop', app: 'portal' }]));
    });

    it('Stop stops every app that is starting or running, and leaves a failed one alone', async () => {
      const { sent } = bar({ changedFiles: adminAndPortal, previews: { admin: ready(5055), portal: failed('exited: exit 1'), gov: starting } });
      fireEvent.click(button('Stop'));
      await waitFor(() => expect(sent).toEqual([{ type: 'previewStop', app: 'admin' }, { type: 'previewStop', app: 'gov' }]));
      noButton('Stop all');
    });
  });

  describe('"+ name"', () => {
    it('with nothing running, adds the app to what the next start runs', async () => {
      const { sent } = bar();
      fireEvent.click(button('+ gov'));
      expect(sent).toEqual([]);
      expect(chips()).toEqual(['admin', 'gov']);
      expect(chip('gov').textContent).toBe('gov');
      noButton('+ gov');
      fireEvent.click(button('Just run'));
      await waitFor(() => expect(sent).toEqual([{ type: 'previewStart', app: 'admin' }, { type: 'previewStart', app: 'gov' }]));
    });

    it('with something running, starts the app at once', async () => {
      const { sent } = bar({ previews: { admin: ready(5055) } });
      fireEvent.click(button('+ portal'));
      await waitFor(() => expect(sent).toEqual([{ type: 'previewStart', app: 'portal' }]));
      expect(chips()).toEqual(['admin', 'portal']);
    });

    it('is absent when the job cannot start an app now', () => {
      bar({ canStart: false, previews: { admin: ready(5055) } });
      noButton(/^\+ /);
    });
  });

  describe('Run and check in Chrome', () => {
    it('starts the apps, says the check opens when the app is up, and attaches once when every one is ready', async () => {
      const { sent, region } = bar({ changedFiles: adminAndPortal });
      fireEvent.click(button('Run and check in Chrome'));
      await waitFor(() => expect(sent).toEqual([{ type: 'previewStart', app: 'admin' }, { type: 'previewStart', app: 'portal' }]));
      expect(await region.findByText('The check opens when the apps are up')).toBeTruthy();
      expect(button('Stop')).toBeTruthy();
      fireEvent.click(button('the apps come up'));
      await waitFor(() => expect(sent.at(-1)).toEqual({ type: 'attach', purpose: 'ui_check' }));
      fireEvent.click(button('the apps come up'));
      await act(async () => {});
      expect(sent.filter(c => c.type === 'attach')).toHaveLength(1);
    });

    it('opens nothing when an app fails to start', async () => {
      const { sent } = bar({ changedFiles: adminAndPortal });
      fireEvent.click(button('Run and check in Chrome'));
      await waitFor(() => expect(sent).toHaveLength(2));
      fireEvent.click(button('portal fails'));
      fireEvent.click(button('the apps come up'));
      await act(async () => {});
      expect(sent.some(c => c.type === 'attach')).toBe(false);
      expect(screen.queryByText(/The check opens when/)).toBeNull();
    });

    it('opens nothing when the server refuses a start', async () => {
      const { sent } = bar({ changedFiles: adminAndPortal, serverFails: ['portal'] });
      fireEvent.click(button('Run and check in Chrome'));
      await waitFor(() => expect(sent).toHaveLength(2));
      fireEvent.click(button('the apps come up'));
      await act(async () => {});
      expect(sent.some(c => c.type === 'attach')).toBe(false);
    });

    it('opens nothing once the page was left: the apps simply keep running', async () => {
      const { sent, unmount } = bar();
      fireEvent.click(button('Run and check in Chrome'));
      await waitFor(() => expect(sent).toEqual([{ type: 'previewStart', app: 'admin' }]));
      unmount();
      await act(async () => {});
      expect(sent).toEqual([{ type: 'previewStart', app: 'admin' }]);
    });

    it('Stop drops the wait for the check', async () => {
      const { sent } = bar();
      fireEvent.click(button('Run and check in Chrome'));
      await screen.findByText('The check opens when the app is up');
      fireEvent.click(button('Stop'));
      await waitFor(() => expect(sent.at(-1)).toEqual({ type: 'previewStop', app: 'admin' }));
      fireEvent.click(button('Just run'));
      await waitFor(() => expect(sent.at(-1)).toEqual({ type: 'previewStart', app: 'admin' }));
      fireEvent.click(button('the apps come up'));
      await screen.findByRole('button', { name: 'Check in Chrome' });
      expect(sent.some(c => c.type === 'attach')).toBe(false);
    });

    it('is absent, with Check in Chrome, when the job cannot be attached to', () => {
      const { rerender, sent } = bar({ canCheck: false });
      noButton('Run and check in Chrome');
      expect(button('Just run')).toBeTruthy();
      rerender(<Page sent={sent} canCheck={false} previews={{ admin: ready(5055) }} key="up" />);
      noButton('Check in Chrome');
      expect(button('Stop')).toBeTruthy();
    });
  });

  describe('a failed start', () => {
    it('adds one line under the bar with the reason and Retry', async () => {
      const { sent } = bar({ previews: { admin: failed('exited: exit 1\nError: missing .env') } });
      const line = within(screen.getByRole('alert'));
      expect(screen.getByRole('alert').textContent).toBe('admin did not start: exited: exit 1Retry');
      fireEvent.click(line.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(sent).toEqual([{ type: 'previewStart', app: 'admin' }]));
    });

    it('held by another job\'s app: its ticket as a link and Stop it and retry', () => {
      const holder = { jobId: 'job-4031', app: 'admin' };
      const onStopAndRetry = vi.fn();
      bar({
        previews: { admin: failed('port_in_use: port 5055 is in use by the admin preview of job job-4031; stop it and start the preview again', holder) },
        jobs: [{ id: 'job-4031', ticketKey: 'ABC-4031' }], onStopAndRetry,
      });
      const alert = screen.getByRole('alert');
      expect(chip('admin').textContent).toBe('adminport in use');
      expect(alert.textContent).toBe('Port 5055 is used by the admin app of ABC-4031.Stop it and retry');
      expect(within(alert).getByRole('link', { name: 'ABC-4031' }).getAttribute('href')).toBe('#/jobs/job-4031');
      expect(within(alert).queryByRole('button', { name: 'Retry' })).toBeNull();
      fireEvent.click(within(alert).getByRole('button', { name: 'Stop it and retry' }));
      expect(onStopAndRetry).toHaveBeenCalledWith(holder, 'admin');
    });

    it('held by a program the runner did not start: the runner\'s words and Retry', () => {
      bar({ previews: { admin: failed('port_in_use: port 5055 is in use by pid 4242 (node); stop it and start the preview again') }, onStopAndRetry: vi.fn() });
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toBe('admin did not start: port 5055 is in use by pid 4242 (node); stop it and start the preview againRetry');
      expect(within(alert).queryByRole('button', { name: 'Stop it and retry' })).toBeNull();
    });

    it('has no button when the job cannot start an app now', () => {
      bar({ canStart: false, previews: { admin: failed('exited: exit 1') } });
      expect(within(screen.getByRole('alert')).queryByRole('button')).toBeNull();
    });
  });

  describe('the ⋯ menu', () => {
    it('offers to start each stopped app too, to switch to each other environment, and to show a failed app\'s output', async () => {
      const onSwitchEnvironment = vi.fn();
      const { sent } = bar({ previews: { admin: ready(5055), portal: failed('exited: exit 1\nError: missing .env') }, environments: ['UAT', 'Dev', 'Staging'], onSwitchEnvironment });
      const menu = await openMenu();
      expect(menu.getAllByRole('menuitem').map(i => i.textContent)).toEqual(['Start portal too', 'Start gov too', 'Switch to UAT', 'Switch to Staging', 'Show portal\'s output']);
      fireEvent.click(menu.getByRole('menuitem', { name: 'Start gov too' }));
      await waitFor(() => expect(sent).toEqual([{ type: 'previewStart', app: 'gov' }]));
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('switches the environment', async () => {
      const onSwitchEnvironment = vi.fn();
      bar({ environments: ['UAT', 'Dev'], onSwitchEnvironment });
      fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Switch to UAT' }));
      expect(onSwitchEnvironment).toHaveBeenCalledWith('UAT');
    });

    it('shows the failed app\'s output under the bar, and hides it again', async () => {
      bar({ previews: { admin: failed('exited: exit 1\nError: missing .env') } });
      expect(screen.queryByText(/missing \.env/)).toBeNull();
      fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Show admin\'s output' }));
      expect(screen.getByText(/missing \.env/)).toBeTruthy();
      fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Hide admin\'s output' }));
      expect(screen.queryByText(/missing \.env/)).toBeNull();
    });

    it('with nothing running, Start too adds the app to the next start', async () => {
      const { sent } = bar();
      fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Start portal too' }));
      expect(sent).toEqual([]);
      expect(chips()).toEqual(['admin', 'portal']);
    });

    it('is absent when it would be empty', () => {
      bar({ environment: one, changedFiles: [] });
      noButton('More for the apps');
    });
  });

  it('nothing is ever rendered disabled', async () => {
    const states: Over[] = [
      {}, { changedFiles: [] }, { canStart: false }, { canCheck: false },
      { previews: { admin: starting } }, { previews: { admin: ready(5055) }, canCheck: false }, { previews: { admin: failed('exited: exit 1') }, canStart: false },
      { previews: { admin: ready(5055), portal: starting, gov: failed('start_timeout: no answer') }, environments: ['UAT', 'Dev'], onSwitchEnvironment: vi.fn() },
    ];
    for (const state of states) {
      const { container } = bar(state);
      if (screen.queryByRole('button', { name: 'More for the apps' })) await openMenu();
      expect([...container.ownerDocument.querySelectorAll('button, a, [role=menuitem]')].filter(el => (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true')).toEqual([]);
      cleanup();
    }
  });

  it('on a phone the chips take the first line and the primary button is full width and 44 px tall, with Stop beside it', () => {
    const { rerender, sent } = bar();
    expect(screen.getByRole('list', { name: 'Apps of this job' }).parentElement!.className).toContain('max-sm:basis-full');
    const primary = button('Run and check in Chrome');
    expect(primary.className).toContain('max-sm:h-11');
    expect(primary.className).toContain('max-sm:flex-1');
    rerender(<Page sent={sent} previews={{ admin: ready(5055) }} key="up" />);
    expect(button('Check in Chrome').className).toContain('max-sm:h-11');
    expect(button('Check in Chrome').className).toContain('max-sm:flex-1');
    expect(button('Stop').className).toContain('max-sm:h-11');
    expect(button('Check in Chrome').parentElement).toBe(button('Stop').parentElement);
  });

  it('the chips keep their own width, so the buttons go to the next line rather than squeeze the chips', () => {
    bar();
    const area = screen.getByRole('list', { name: 'Apps of this job' }).parentElement!.className.split(' ');
    expect(area).toContain('flex-auto');
    expect(area).not.toContain('flex-1');
  });

  it('an app the environment no longer lists still shows while it runs, and stops with the rest', async () => {
    const { sent } = bar({ environment: one, changedFiles: [], previews: { old: ready(5999) } });
    expect(chips()).toEqual(['admin', 'old']);
    fireEvent.click(button('Stop'));
    await waitFor(() => expect(sent).toEqual([{ type: 'previewStop', app: 'old' }]));
  });

  it('takes one more control beside its buttons', () => {
    bar({ extra: <button>Continue without a browser check</button> });
    expect(button('Continue without a browser check').parentElement).toBe(button('Just run').parentElement);
  });
});
