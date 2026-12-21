import { useEffect, useRef, useState, type ReactNode } from 'react';
import { touchedApps, type Environment, type JobState, type PortHolder, type Preview } from '@runner-next/core';
import type { Command } from '../lib/api';
import { desktop, inAppWords } from '../lib/desktop';
import { Button } from './ui';
import { Popover, PopoverContent, PopoverTrigger } from './shadcn/popover';

/** Another job's preview holding the port, as the runner words it in a failed preview or a failed browser check. */
export function portClash(detail: string): { port: number; app: string; jobId: string } | null {
  const m = /port (\d+) is in use by the (\S+) preview of job ([^\s;]+)/.exec(detail);
  return m ? { port: Number(m[1]), app: m[2]!, jobId: m[3]! } : null;
}

export interface JobRef { id: string; ticketKey: string }

/** A link to the job that holds a port, by its ticket when the job list knows it. */
export function JobLink({ jobId, jobs }: { jobId: string; jobs: JobRef[] }) {
  return <a className="font-medium underline" href={`#/jobs/${jobId}`}>{jobs.find(j => j.id === jobId)?.ticketKey ?? `job ${jobId.slice(0, 8)}`}</a>;
}

export interface CheckWhenUp {
  /** The apps Run and check started and waits for; null when no check is waiting. */
  waitingFor: string[] | null;
  /** Called once the starts were sent and the job lists the apps as starting. */
  arm(apps: string[]): void;
  drop(): void;
}

/**
 * The intent behind "Run and check in Chrome": once every app it started is ready, Check UI with Claude opens, once.
 * It is the page's state, so leaving the job page drops it and the apps simply keep running. An app that failed, or
 * that the job no longer lists, drops it too: nothing opens.
 */
export function useCheckWhenUp(previews: JobState['previews'], canCheck: boolean, attach: () => void): CheckWhenUp {
  const [waitingFor, setWaitingFor] = useState<string[] | null>(null);
  const open = useRef(attach);
  open.current = attach;
  useEffect(() => {
    if (!waitingFor) return;
    const states = waitingFor.map(a => previews[a]?.status);
    if (states.some(s => s === undefined || s === 'failed')) setWaitingFor(null);
    else if (canCheck && states.every(s => s === 'ready')) {
      setWaitingFor(null);
      open.current();
    }
  }, [waitingFor, previews, canCheck]);
  return { waitingFor, arm: setWaitingFor, drop: () => setWaitingFor(null) };
}

/** Whole seconds since this page first saw each app starting; the job's state keeps no start time. */
function useStartingSeconds(previews: JobState['previews']): Record<string, number> {
  const since = useRef<Record<string, number>>({});
  const [, tick] = useState(0);
  const now = Date.now();
  const startingNow = Object.keys(previews).filter(a => previews[a]!.status === 'starting');
  for (const a of Object.keys(since.current)) if (!startingNow.includes(a)) delete since.current[a];
  for (const a of startingNow) since.current[a] ??= now;
  const any = startingNow.length > 0;
  useEffect(() => {
    if (!any) return;
    const t = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(t);
  }, [any]);
  return Object.fromEntries(startingNow.map(a => [a, Math.floor((now - since.current[a]!) / 1000)]));
}

const STOPPED_AFTER_READY = 'the preview stopped: ';
const SHORT: Record<string, string> = {
  port_in_use: 'port in use', start_timeout: 'no answer', exited: 'stopped early', spawn_failed: 'could not start', app_unknown: 'not in environment',
};

/** Two or three words for a failed app's chip, from the reason the runner gave. */
function shortReason(detail: string): string {
  if (detail.startsWith(STOPPED_AFTER_READY)) return 'stopped';
  return SHORT[detail.split(':')[0]!] ?? 'failed';
}

const firstLine = (detail: string) => detail.split('\n')[0]!;

const chipBase = 'inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-xs';
const big = 'max-sm:h-11';
const menuItem = 'block w-full rounded-md px-2 py-1.5 text-left text-[13px] text-ink-900 hover:bg-ink-100';

/**
 * The apps of a job on one line (plan 26): a chip per app the job changed, one button that runs them and opens the
 * check in the operator's Chrome, and Stop. What cannot be done now is absent, never disabled; `canStart`, `canStop`
 * and `canCheck` come from the server's allowedActions.
 */
export function AppsBar({ environment, environments = [], previews, changedFiles, canStart, canStop, canCheck, check, jobs = [], send, onStopAndRetry, onSwitchEnvironment, onRunAndCheck, extra, note, bare = false }: {
  environment: Environment;
  /** Every environment of the repo by name; with `onSwitchEnvironment`, the menu offers the others. */
  environments?: string[];
  previews: JobState['previews']; changedFiles: string[];
  canStart: boolean; canStop: boolean; canCheck: boolean;
  check: CheckWhenUp;
  jobs?: JobRef[];
  send: (c: Command) => Promise<void>;
  /** Stops the other job's app that holds the port and starts this job's app again. */
  onStopAndRetry?: (holder: PortHolder, app: string) => void;
  onSwitchEnvironment?: (name: string) => void;
  /** The job's own check in the operator's Chrome: the runner starts the apps and the check in its turn, in place of the page doing both. */
  onRunAndCheck?: () => void;
  /** One more control beside the bar's buttons, such as Continue without a browser check. */
  extra?: ReactNode;
  /** Under the bar while a check can be started: why it would run in Chrome (board 42). */
  note?: ReactNode;
  /** Inside another box, such as the message box: no border of its own. */
  bare?: boolean;
}) {
  const [added, setAdded] = useState<string[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [outputOf, setOutputOf] = useState<string | null>(null);
  const seconds = useStartingSeconds(previews);

  const known = environment.apps.map(a => a.name);
  const touched = touchedApps(environment, changedFiles).map(a => a.name);
  const matched = new Set(environment.apps.filter(a => a.changedPaths.some(prefix => changedFiles.some(f => f.startsWith(prefix)))).map(a => a.name));
  // With no path of any app matched, the change is served by the first app: it is the changed one once there is a change.
  const changed = (name: string) => matched.size > 0 ? matched.has(name) : changedFiles.length > 0 && touched.includes(name);
  const shown = [
    ...known.filter(n => touched.includes(n) || added.includes(n) || previews[n]),
    ...Object.keys(previews).filter(n => !known.includes(n)),
  ];
  const status = (name: string): Preview['status'] | 'stopped' => previews[name]?.status ?? 'stopped';
  const up = (name: string) => status(name) === 'starting' || status(name) === 'ready';
  const upNow = shown.filter(up);
  const readyNow = shown.filter(n => status(n) === 'ready');
  const anyStarting = shown.some(n => status(n) === 'starting');
  const failedNow = shown.filter(n => status(n) === 'failed');
  const toRun = shown.filter(n => known.includes(n) && !up(n));
  const others = known.filter(n => !shown.includes(n));
  const each = async (commands: Command[]) => { for (const c of commands) await send(c); };
  const start = (apps: string[]) => each(apps.map(app => ({ type: 'previewStart', app })));
  const addOrStart = (name: string) => {
    if (upNow.length > 0) void start([name]);
    else setAdded(a => [...a, name]);
  };
  const runAndCheck = async () => {
    if (onRunAndCheck) return onRunAndCheck();
    await start(toRun);
    check.arm(toRun);
  };
  const stop = () => {
    check.drop();
    void each(upNow.map(app => ({ type: 'previewStop', app })));
  };

  const startToo = canStart ? known.filter(n => !up(n) && (upNow.length > 0 || !shown.includes(n))) : [];
  const switchTo = onSwitchEnvironment ? environments.filter(n => n !== environment.name) : [];
  const withOutput = failedNow.filter(n => previews[n]!.detail);
  const hasMenu = startToo.length + switchTo.length + withOutput.length > 0;
  const pick = (act: () => void) => () => { setMenuOpen(false); act(); };

  const app = desktop();
  const chip = (name: string): ReactNode => {
    const preview = previews[name];
    const dot = (tone: string) => <span className={`size-1.5 shrink-0 rounded-full ${tone}`} />;
    const label = <span className="truncate font-medium text-ink-900">{name}</span>;
    if (preview?.status === 'ready' && preview.url) {
      return (
        <li key={name} aria-label={name} className={app ? 'flex min-w-0 items-center gap-1' : 'min-w-0'}>
          <a href={preview.url} target="_blank" rel="noreferrer" className={`${chipBase} border-emerald-200 bg-emerald-50 hover:bg-emerald-100`}>
            {dot('bg-emerald-500')}{label}
            <span className="truncate font-mono text-[11px] text-emerald-700">{preview.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span>
            <span className="font-medium text-emerald-800">Open</span>
          </a>
          {app && (
            <button type="button" aria-label={`Open ${name} in the app browser`} title="Open in the app browser, where the agent looks"
              className={`${chipBase} ${big} shrink-0 border-ink-200 bg-white font-medium text-ink-700 hover:bg-ink-100`}
              onClick={() => void app.openInAppBrowser(preview.url!)}>App browser</button>
          )}
        </li>
      );
    }
    if (preview?.status === 'starting') {
      return <li key={name} aria-label={name} className={`${chipBase} border-blue-50 bg-blue-50`}>{dot('animate-pulse bg-blue-500')}{label}<span className="text-blue-700">starting {seconds[name] ?? 0}s</span></li>;
    }
    if (preview?.status === 'failed') {
      return <li key={name} aria-label={name} className={`${chipBase} border-rose-200 bg-rose-50`}>{dot('bg-rose-500')}{label}<span className="text-rose-700">{shortReason(preview.detail ?? '')}</span></li>;
    }
    return <li key={name} aria-label={name} className={`${chipBase} border-ink-300 bg-white`}>{dot('bg-ink-300')}{label}{changed(name) && <span className="text-amber-700">changed</span>}</li>;
  };

  const failure = (name: string): ReactNode => {
    const preview = previews[name]!;
    const detail = preview.detail ?? 'the app failed';
    const line = firstLine(detail);
    const port = /port (\d+) is in use/.exec(line)?.[1];
    // A failure recorded before plan 25 names the other job in words only.
    const holder = preview.holder ?? portClash(line);
    const canRetry = canStart && known.includes(name);
    return (
      <div key={name} role="alert" className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-rose-700 [overflow-wrap:anywhere]">
        {holder && port
          ? <span className="min-w-0">Port {port} is used by the {holder.app} app of <JobLink jobId={holder.jobId} jobs={jobs} />.</span>
          : <span className="min-w-0">{line.startsWith(STOPPED_AFTER_READY) ? `${name} stopped: ${line.slice(STOPPED_AFTER_READY.length)}` : `${name} did not start: ${line.replace(/^port_in_use: /, '')}`}</span>}
        {canRetry && (preview.holder && onStopAndRetry
          ? <Button onClick={() => onStopAndRetry(preview.holder!, name)}>Stop it and retry</Button>
          : <Button onClick={() => void start([name])}>Retry</Button>)}
      </div>
    );
  };

  const several = (check.waitingFor?.length ?? 0) > 1;
  return (
    <section aria-label="Apps" className="min-w-0 basis-full space-y-1.5">
      <div className={`flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2 ${bare ? '' : 'rounded-lg border border-ink-200 bg-white px-3 py-2'}`}>
        <span className="shrink-0 text-[13px] font-medium text-ink-700">{readyNow.length > 0 ? 'Running on' : 'Try it on'} {environment.name}</span>
        <div className="flex min-w-0 flex-auto flex-wrap items-center gap-1.5 max-sm:basis-full">
          <ul aria-label="Apps of this job" className="flex min-w-0 flex-wrap items-center gap-1.5">{shown.map(chip)}</ul>
          {canStart && others.map(name => (
            <button key={name} type="button" className="inline-flex h-7 items-center rounded-full border border-dashed border-ink-300 px-2 text-xs text-ink-600 hover:bg-ink-100 hover:text-ink-900" onClick={() => addOrStart(name)}>+ {name}</button>
          ))}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 max-sm:basis-full">
          {anyStarting && check.waitingFor && <span className="text-xs text-ink-500 max-sm:basis-full">The check opens when the {several ? 'apps are' : 'app is'} up</span>}
          {upNow.length === 0 && canStart && toRun.length > 0 && canCheck && <Button tone="primary" className={`${big} max-sm:flex-1`} onClick={() => void runAndCheck()}>{inAppWords('Run and check in Chrome')}</Button>}
          {upNow.length === 0 && canStart && toRun.length > 0 && <Button className={canCheck ? big : `${big} max-sm:flex-1`} onClick={() => void start(toRun)}>Just run</Button>}
          {!anyStarting && readyNow.length > 0 && canCheck && (
            <Button tone="primary" className={`${big} max-sm:flex-1`} onClick={() => void send({ type: 'attach', purpose: 'ui_check' })}
              title={inAppWords('Starts a Claude session that tests each acceptance criterion in your own Chrome, using the Claude in Chrome extension and your Chrome profile. It cannot change code.')}>
              {inAppWords(readyNow.length === 1 ? 'Check in Chrome' : readyNow.length === 2 ? 'Check both in Chrome' : 'Check all in Chrome')}
            </Button>
          )}
          {upNow.length > 0 && canStop && <Button className={big} onClick={stop}>Stop</Button>}
          {extra}
          {hasMenu && (
            <Popover open={menuOpen} onOpenChange={setMenuOpen}>
              <PopoverTrigger asChild>
                <button type="button" aria-label="More for the apps" className={`flex h-8 w-9 shrink-0 items-center justify-center rounded-md border border-ink-300 bg-white text-ink-700 hover:bg-ink-50 ${big}`}>⋯</button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-60 p-1.5">
                <div role="menu" aria-label="More for the apps">
                  {startToo.map(n => <button key={`start ${n}`} type="button" role="menuitem" className={menuItem} onClick={pick(() => addOrStart(n))}>Start {n} too</button>)}
                  {switchTo.map(n => <button key={`switch ${n}`} type="button" role="menuitem" className={menuItem} onClick={pick(() => onSwitchEnvironment!(n))}>Switch to {n}</button>)}
                  {withOutput.map(n => (
                    <button key={`output ${n}`} type="button" role="menuitem" className={menuItem} onClick={pick(() => setOutputOf(o => o === n ? null : n))}>{outputOf === n ? 'Hide' : 'Show'} {n}'s output</button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          )}
        </div>
      </div>
      {canCheck && note}
      {failedNow.map(failure)}
      {outputOf && previews[outputOf]?.status === 'failed' && (
        <pre aria-label={`Output of ${outputOf}`} className="max-h-48 overflow-x-hidden overflow-y-auto whitespace-pre-wrap break-words rounded bg-ink-900 p-2 text-[11px] text-ink-100">{previews[outputOf]!.detail}</pre>
      )}
    </section>
  );
}
