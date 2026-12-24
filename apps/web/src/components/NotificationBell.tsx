import { useEffect, useRef, useState } from 'react';
import { ATTENTION_LABELS } from '@runner-next/core';
import { api } from '../lib/api';
import { entryKey, lookingAt, newEntries, newsKey, newsPath, tabTitle, waited, wanted, wantedNews, type AttentionEntry, type NotificationsView } from '../lib/attention';
import { desktop } from '../lib/desktop';
import { go } from '../lib/router';
import { Popover, PopoverContent, PopoverTrigger } from './shadcn/popover';
import { NotificationSettingsDialog } from './NotificationSettings';

/** A system notification, unless its page is in front of the person; a click brings the app forward and opens that page. */
function show(title: string, body: string, tag: string, path: string): void {
  if (lookingAt(path)) return;
  const n = new Notification(title, { body, tag });
  n.onclick = () => { desktop()?.show(); window.focus(); go(path); n.close(); };
}

/**
 * The bell in the header: how many jobs wait for an operator, the list, and the way to the notification settings.
 * It also keeps the count in the tab title (and, in the desktop app, on its Dock badge and tray) and shows a system notification for an entry that was not there before,
 * when the user switched those on and the browser allows them. A session's reply and a finished job are told the same way
 * and not listed: they wait for nobody (plan 75).
 */
export function NotificationBell({ pollMs = 5000, settingsOpen, onSettingsOpen }: { pollMs?: number; settingsOpen: boolean; onSettingsOpen: (open: boolean) => void }) {
  const [entries, setEntries] = useState<AttentionEntry[]>([]);
  const [view, setView] = useState<NotificationsView | null>(null);
  const [open, setOpen] = useState(false);
  const seen = useRef<Set<string> | null>(null);
  const told = useRef<Set<string> | null>(null);
  const settings = useRef<NotificationsView['settings'] | null>(null);
  settings.current = view?.settings ?? null;

  useEffect(() => {
    let live = true;
    void api.notifications().then(v => { if (live) setView(v); }).catch(() => {});
    const load = () => api.attention().then(({ attention: list, news }) => {
      if (!live) return;
      const s = settings.current;
      if (s?.browser && 'Notification' in window && Notification.permission === 'granted') {
        for (const e of newEntries(seen.current, list)) if (wanted(s, e)) show(`${e.ticketKey}: ${ATTENTION_LABELS[e.kind]}`, e.line, entryKey(e), `/jobs/${e.jobId}`);
        for (const n of news) if (told.current?.has(newsKey(n)) === false && wantedNews(s, n)) show(n.title, n.line, newsKey(n), newsPath(n));
      }
      seen.current = new Set(list.map(entryKey));
      told.current = new Set(news.map(newsKey));
      setEntries(list);
    }).catch(() => {});
    void load();
    const t = setInterval(load, pollMs);
    return () => { live = false; clearInterval(t); };
  }, [pollMs]);

  useEffect(() => {
    document.title = tabTitle(entries.length);
    desktop()?.setWaiting(entries.length);
    return () => { document.title = tabTitle(0); desktop()?.setWaiting(0); };
  }, [entries.length]);

  const now = Date.now();
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger aria-label={entries.length === 0 ? 'Notifications: nothing waits' : `Notifications: ${entries.length} waiting`}
          className="relative flex size-8 items-center justify-center rounded-full border border-ink-200 text-ink-600 transition-colors outline-none hover:bg-ink-100 focus-visible:ring-2 focus-visible:ring-brand data-[state=open]:border-ink-300 data-[state=open]:bg-ink-100">
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9zM10 20a2.2 2.2 0 0 0 4 0" />
          </svg>
          {entries.length > 0 && (
            <span aria-hidden className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] leading-none font-semibold text-on-brand">
              {entries.length > 99 ? '99+' : entries.length}
            </span>
          )}
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] border-ink-200 p-0">
          <div className="flex items-baseline justify-between gap-3 border-b border-ink-200 px-4 py-3">
            <h2 className="text-sm font-semibold text-ink-900">Waiting for you</h2>
            <span className="text-xs text-ink-500">{entries.length === 0 ? 'nothing' : entries.length === 1 ? '1 job' : `${entries.length} jobs`}</span>
          </div>
          {entries.length === 0
            ? <p className="px-4 py-6 text-center text-[13px] text-ink-500">No job waits for an operator.</p>
            : (
              <ul aria-label="Jobs waiting" className="max-h-[min(24rem,60vh)] divide-y divide-ink-200 overflow-y-auto">
                {entries.map(e => (
                  <li key={entryKey(e)}>
                    <a href={`#/jobs/${e.jobId}`} onClick={() => setOpen(false)} className="block px-4 py-3 transition-colors hover:bg-ink-50 focus-visible:bg-ink-50 focus-visible:outline-none">
                      <span className="flex items-baseline gap-2">
                        <span className="font-mono text-[13px] font-medium text-ink-900">{e.ticketKey}</span>
                        <span className="text-[13px] text-ink-600">{ATTENTION_LABELS[e.kind]}</span>
                        <span className="ml-auto shrink-0 text-xs text-ink-500">{waited(e.since, now)}</span>
                      </span>
                      <span className="mt-0.5 line-clamp-2 text-[13px] leading-5 text-ink-600 [overflow-wrap:anywhere]">{e.line}</span>
                      <span className="mt-0.5 block text-xs text-ink-500">{e.repo}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          <div className="border-t border-ink-200 px-2 py-1.5">
            <button onClick={() => { setOpen(false); onSettingsOpen(true); }}
              className="w-full rounded-md px-2 py-1.5 text-left text-[13px] font-medium text-ink-600 transition-colors hover:bg-ink-100 hover:text-ink-900">Notification settings</button>
          </div>
        </PopoverContent>
      </Popover>
      {settingsOpen && view && <NotificationSettingsDialog view={view} onView={setView} onClose={() => onSettingsOpen(false)} />}
    </>
  );
}
