import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { loadSettings } from '../lib/api';

type Frame = { t: 'o'; d: string } | { t: 'exit'; code: number } | { t: 'hello'; driver: boolean; live: boolean } | { t: 'closed' };

/** The job's agent session as the runner's terminal shows it; keys reach the agent only from the operator who attached. */
export function TerminalPanel({ jobId }: { jobId: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ driver: boolean; live: boolean; connected: boolean; ended: boolean }>({ driver: false, live: false, connected: false, ended: false });

  useEffect(() => {
    const settings = loadSettings();
    if (!settings || !host.current) return;
    const term = new Terminal({ fontSize: 12, convertEol: false, cursorBlink: true, theme: { background: '#1c1917' } });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    // A terminal in a hidden tab has no size; fitting it then throws inside xterm. The observer fits it once shown.
    const shown = () => (host.current?.clientWidth ?? 0) > 0;
    if (shown()) fit.fit();
    const url = `${settings.url.replace(/\/$/, '').replace(/^http/, 'ws')}/jobs/${jobId}/terminal`;
    const ws = new WebSocket(url, ['rn.terminal', `rn.bearer.${settings.token}`]);
    let driver = false;
    let disposed = false;
    const resize = () => {
      if (disposed || !shown()) return;
      fit.fit();
      if (driver && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'r', cols: term.cols, rows: term.rows }));
    };
    ws.onopen = () => setState(s => ({ ...s, connected: true }));
    ws.onclose = () => setState(s => ({ ...s, connected: false, live: false }));
    ws.onmessage = e => {
      if (disposed) return;
      const f = JSON.parse(String(e.data)) as Frame;
      if (f.t === 'o') term.write(f.d);
      else if (f.t === 'hello') {
        driver = f.driver;
        setState({ driver: f.driver, live: f.live, connected: true, ended: false });
        resize();
      } else if (f.t === 'closed' || f.t === 'exit') setState(s => ({ ...s, live: false, ended: true }));
    };
    const typing = term.onData(d => { if (driver && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'i', d })); });
    const observer = new ResizeObserver(resize);
    observer.observe(host.current);
    return () => {
      disposed = true;
      observer.disconnect();
      typing.dispose();
      ws.onmessage = null;
      ws.close();
      // xterm 5.5 may still run a queued viewport refresh in this frame; dispose after it.
      requestAnimationFrame(() => term.dispose());
    };
  }, [jobId]);

  return (
    <div className="space-y-1">
      <p role="status" className="flex items-center gap-2 text-xs text-ink-500">
        <span className={`rounded-full px-2 py-px font-medium ${state.live ? 'bg-emerald-50 text-emerald-700' : state.ended ? 'bg-ink-100 text-ink-600' : 'bg-amber-50 text-amber-700'}`}>
          {state.live ? 'Live' : state.ended ? 'Ended' : state.connected ? 'Not open yet' : 'Connecting'}
        </span>
        {!state.connected ? 'Connecting to the terminal…'
          : state.live ? (state.driver ? 'You are driving this session. Detach to hand it back to the runner.' : 'Watching: another operator is driving.')
          : state.ended ? 'The terminal session has ended. Attach terminal opens it again.'
          : 'The runner opens the session a few seconds after Attach.'}
      </p>
      <div ref={host} className="h-96 w-full overflow-hidden rounded bg-ink-900 p-1" />
    </div>
  );
}
