import { useCallback, useEffect, useState } from 'react';
import { api, type DesktopAsk, type RunnerView } from '../lib/api';
import { Button, Card, ErrorText } from './ui';

type WithDesktop = RunnerView & { desktop: NonNullable<RunnerView['desktop']> };

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const OPEN_WAIT_MS = 45_000;

/** The runners that can open the desktop app (board 42), and asking one of them to. */
function useDesktop() {
  const [runners, setRunners] = useState<WithDesktop[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const all = await api.runners();
    const mine = all.filter((r): r is WithDesktop => !!r.desktop);
    setRunners(mine);
    return mine;
  }, []);
  useEffect(() => { Promise.resolve().then(load).catch(() => setRunners([])); }, [load]);

  const ask = async (runnerId: string, a: DesktopAsk, done: (rs: WithDesktop[]) => boolean) => {
    setError(null);
    setBusy(runnerId);
    try {
      const id = await api.desktopRequest(runnerId, a);
      for (;;) {
        const state = await api.desktopRequestState(id);
        if (state.status === 'failed') throw new Error(state.error);
        if (state.status === 'done') break;
        await sleep(1000);
      }
      // The runner says the app is open with its next hello, a few seconds after it starts.
      const until = Date.now() + OPEN_WAIT_MS;
      while (!done(await load())) {
        if (Date.now() > until) throw new Error('The runner started the app, but it has not said it is open. Look for its window, or try again.');
        await sleep(2000);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };
  const open = (runnerId: string) => ask(runnerId, { kind: 'open' }, rs => rs.some(r => r.id === runnerId && r.desktop.open));
  const atSignIn = (runnerId: string, on: boolean) => ask(runnerId, { kind: 'atSignIn', on }, rs => rs.some(r => r.id === runnerId && r.desktop.atSignIn === on));
  return { runners, busy, error, open, atSignIn };
}

const dot = (tone: string) => <span className={`size-2 shrink-0 rounded-full ${tone}`} />;

/** Settings: each runner's desktop app, opened from here, and whether it opens at sign-in. */
export function DesktopAppCard() {
  const d = useDesktop();
  if (!d.runners?.length) return null;
  const several = d.runners.length > 1;
  return (
    <Card title="Desktop app" description="Runner Next in its own window, with the app browser that UI checks and page questions use.">
      <div className="space-y-4">
        {d.runners.map(r => (
          <div key={r.id} className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex items-center gap-2 text-sm text-ink-700">
                {d.busy === r.id && !r.desktop.open ? dot('bg-amber-500') : dot(r.desktop.open ? 'bg-emerald-500' : 'bg-ink-300')}
                {several && <b className="font-medium text-ink-900">{r.name}:</b>}
                {d.busy === r.id && !r.desktop.open ? `Opening on ${r.name}…` : r.desktop.open ? 'Open · checks run in the app browser' : 'Closed · checks run in your Chrome'}
              </span>
              {!r.desktop.open && <Button tone="primary" className="ml-auto" disabled={d.busy !== null} onClick={() => void d.open(r.id)}>Open the desktop app</Button>}
            </div>
            {r.desktop.atSignIn !== null && (
              <label className="flex items-center gap-2 text-sm text-ink-700">
                <input type="checkbox" className="size-4 accent-brand" checked={r.desktop.atSignIn} disabled={d.busy !== null}
                  onChange={e => void d.atSignIn(r.id, e.target.checked)} />
                Open it when I sign in to this computer
              </label>
            )}
          </div>
        ))}
        <ErrorText error={d.error} />
      </div>
    </Card>
  );
}

/**
 * On a job: the check would run in Chrome because the desktop app is closed. The runner is the job's, or else the
 * only one that can open the app.
 */
export function DesktopClosedNote({ runnerId }: { runnerId: string | null }) {
  const d = useDesktop();
  const r = runnerId ? d.runners?.find(x => x.id === runnerId) : d.runners?.length === 1 ? d.runners[0] : undefined;
  if (!r || r.desktop.open) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-ink-800">
      <span className="min-w-0 flex-1">{d.busy === r.id ? `Opening the desktop app on ${r.name}…` : <>The check will run in <b>your Chrome</b>: the desktop app is closed.</>}</span>
      <Button disabled={d.busy !== null} onClick={() => void d.open(r.id)}>Open the desktop app</Button>
      {d.error && <div className="basis-full"><ErrorText error={d.error} /></div>}
    </div>
  );
}
