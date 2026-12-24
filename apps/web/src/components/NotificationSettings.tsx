import { useState } from 'react';
import { ATTENTION_KINDS, ATTENTION_LABELS, type AttentionKind } from '@runner-next/core';
import { api } from '../lib/api';
import { desktop } from '../lib/desktop';
import { linkBaseOf, type NotificationSettings, type NotificationsView } from '../lib/attention';
import { Button, ErrorText, Select, Switch, inputClass } from './ui';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './shadcn/dialog';

const message = (e: unknown) => e instanceof Error ? `${(e as { code?: string }).code ?? 'error'}: ${e.message}` : String(e);
const JOB_KINDS = ATTENTION_KINDS.filter(k => k !== 'finished');
const NOT_ALLOWED = 'The browser does not allow notifications from this page. Allow them in the browser\'s site settings, then turn this on again.';
const REMINDERS = [15, 30, 60, 120];
const APP = { slack: 'Slack', teams: 'Teams' } as const;
const HINT = {
  slack: 'An incoming webhook address on hooks.slack.com.',
  teams: 'A workflow webhook address: a host ending in .webhook.office.com, .logic.azure.com or .powerplatform.com.',
} as const;

/**
 * How the signed-in user is told that a job waits: system notifications from this browser, and a message to their own
 * Slack or Teams webhook. Every change is saved at once. The webhook address is typed here once and is never shown
 * again; the control plane keeps it outside its database.
 */
export function NotificationSettingsDialog({ view, onView, onClose }: { view: NotificationsView; onView: (v: NotificationsView) => void; onClose: () => void }) {
  const { settings } = view;
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [replacing, setReplacing] = useState(false);

  const attempt = async (work: () => Promise<NotificationsView | void>, done?: () => void) => {
    setError(null);
    setNote(null);
    try {
      const v = await work();
      if (v) onView(v);
      done?.();
    } catch (e) {
      setError(message(e));
    }
  };
  const save = (patch: Partial<NotificationSettings>) => attempt(() => api.saveNotifications({ ...settings, ...patch, linkBase: linkBaseOf(window.location) }));

  const browser = async (on: boolean) => {
    if (!on) return save({ browser: false });
    setError(null);
    if (!('Notification' in window)) return setError('This browser has no system notifications.');
    // Asked here, when the switch is turned on, and never when the page loads.
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') return setError(NOT_ALLOWED);
    return save({ browser: true });
  };

  const testBrowser = () => {
    setError(null);
    setNote(null);
    if (Notification.permission !== 'granted') return setError(NOT_ALLOWED);
    const n = new Notification('Runner Next', { body: 'Notifications work. A click on one opens the job or the session it is about.' });
    n.onclick = () => { desktop()?.show(); window.focus(); n.close(); };
    setNote(`Sent. If nothing appeared, allow notifications for ${desktop() ? 'Runner Next (it is named Electron when it runs from its folder)' : 'this browser'} in your computer's settings; on a Mac, System Settings, Notifications.`);
  };

  const toggleKinds = (kinds: readonly AttentionKind[], on: boolean) => save({ kinds: ATTENTION_KINDS.filter(x => kinds.includes(x) ? on : settings.kinds.includes(x)) });
  const jobs = JOB_KINDS.some(k => settings.kinds.includes(k));
  const saveWebhook = () => attempt(() => api.setNotificationWebhook(url.trim()), () => { setUrl(''); setReplacing(false); });
  const test = () => attempt(async () => { await api.testNotification(); }, () => setNote(`Sent. Look for "Runner Next can reach this channel" in ${APP[settings.chatKind]}.`))
    .then(() => api.notifications()).then(onView).catch(() => {});

  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const reminders = settings.remindAfterMinutes !== null && !REMINDERS.includes(settings.remindAfterMinutes) ? [...REMINDERS, settings.remindAfterMinutes].sort((a, b) => a - b) : REMINDERS;

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Notification settings</DialogTitle>
          <DialogDescription>How you are told that a job waits for you. Changes are saved as you make them.</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <Switch checked={settings.browser} onChange={v => void browser(v)} label="System notifications"
            hint={desktop() ? 'They arrive while Runner Next runs, also with its window closed.' : 'From this browser while Runner Next is open in a tab. The browser asks for permission when you turn this on.'} />
          {settings.browser && <div className="-mt-2"><Button aria-label="Send a test notification" onClick={testBrowser}>Send a test</Button></div>}

          <div className="space-y-3 border-t border-ink-200 pt-5">
            <Switch checked={settings.chat} onChange={v => void save({ chat: v })} label="Chat message"
              hint="A message to your own Slack or Teams webhook: the ticket, what waits, one line, the repository, the runner and a link. No code." />
            {settings.chat && (
              <div className="space-y-3 rounded-lg border border-ink-200 p-3.5">
                <label className="flex flex-wrap items-center justify-between gap-2 text-[13px] font-medium text-ink-900">
                  Chat app
                  <Select size="sm" aria-label="Chat app" className="w-28" value={settings.chatKind} onChange={e => void save({ chatKind: e.target.value as 'slack' | 'teams' })}>
                    <option value="slack">Slack</option>
                    <option value="teams">Teams</option>
                  </Select>
                </label>
                <div role="group" aria-label="Webhook address">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="text-[13px] font-medium text-ink-900">Webhook address</span>
                    {view.webhookSet && <span aria-hidden className="font-mono text-xs tracking-widest text-ink-500">••••••••</span>}
                    <span className="ml-auto" />
                    {view.webhookSet && !replacing && (
                      <>
                        <Button onClick={() => void test()}>Send a test</Button>
                        <Button onClick={() => { setReplacing(true); setUrl(''); setError(null); }}>Replace</Button>
                        <Button tone="danger" onClick={() => void attempt(() => api.removeNotificationWebhook())}>Remove</Button>
                      </>
                    )}
                  </div>
                  {(!view.webhookSet || replacing) && (
                    <form className="mt-2 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void saveWebhook(); }}>
                      <input type="password" aria-label={`${APP[settings.chatKind]} webhook address`} className={`${inputClass} h-8 min-w-40 flex-1 font-mono`} value={url}
                        onChange={e => setUrl(e.target.value)} autoComplete="new-password" spellCheck={false} placeholder="https://…" />
                      <Button tone="primary" type="submit" disabled={!url.trim()}>Save</Button>
                      {replacing && <Button type="button" onClick={() => { setReplacing(false); setUrl(''); }}>Cancel</Button>}
                    </form>
                  )}
                  <p className="mt-1.5 text-xs leading-5 text-ink-500">
                    {HINT[settings.chatKind]} {view.webhookSet ? 'It is saved on the control plane\'s machine and is never shown again. Choosing the other chat app removes it.' : 'It is kept on the control plane\'s machine, outside its database.'}
                  </p>
                  {view.lastFailure && (
                    <p className="mt-1.5 text-xs leading-5 text-amber-700">
                      Last message failed: {view.lastFailure.status === null ? 'the channel did not answer' : `the channel answered ${view.lastFailure.status}`}, {new Date(view.lastFailure.at).toLocaleString()}.
                    </p>
                  )}
                </div>
                <label className="flex flex-wrap items-center justify-between gap-2 text-[13px] font-medium text-ink-900">
                  Remind me if a job still waits
                  <Select size="sm" aria-label="Reminder" className="w-32" value={settings.remindAfterMinutes ?? 'off'}
                    onChange={e => void save({ remindAfterMinutes: e.target.value === 'off' ? null : Number(e.target.value) })}>
                    <option value="off">Never</option>
                    {reminders.map(m => <option key={m} value={m}>after {m} min</option>)}
                  </Select>
                </label>
                <div>
                  <Switch checked={settings.quiet !== null} onChange={v => void save({ quiet: v ? { from: '22:00', to: '07:00', timeZone: zone } : null })} label={<span className="text-[13px]">Quiet hours</span>}
                    hint="Chat messages due in these hours are held and sent as one summary when they end. System notifications are not held." />
                  {settings.quiet && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-ink-600">
                      <input type="time" aria-label="Quiet from" className={`${inputClass} h-8 w-28`} value={settings.quiet.from}
                        onChange={e => { if (e.target.value) void save({ quiet: { ...settings.quiet!, from: e.target.value } }); }} />
                      to
                      <input type="time" aria-label="Quiet to" className={`${inputClass} h-8 w-28`} value={settings.quiet.to}
                        onChange={e => { if (e.target.value) void save({ quiet: { ...settings.quiet!, to: e.target.value } }); }} />
                      <span className="text-xs text-ink-500">{settings.quiet.timeZone}</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <fieldset className="border-t border-ink-200 pt-5">
            <legend className="float-left mb-2 w-full text-sm font-medium text-ink-900">Tell me about</legend>
            <div className="clear-both space-y-3">
              <Switch checked={jobs} onChange={v => void toggleKinds(JOB_KINDS, v)} label="A job needs me" hint="It waits for you, or it stopped." />
              {jobs && (
                <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-lg border border-ink-200 p-3 sm:grid-cols-2">
                  {JOB_KINDS.map(k => (
                    <label key={k} className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-900">
                      <input type="checkbox" className="size-4 accent-brand" checked={settings.kinds.includes(k)} onChange={e => void toggleKinds([k], e.target.checked)} />
                      {ATTENTION_LABELS[k]}
                    </label>
                  ))}
                </div>
              )}
              <Switch checked={settings.sessions} onChange={v => void save({ sessions: v })} label="A session replied or failed"
                hint="Only when you are not looking at that session. Not sent to chat." />
              <Switch checked={settings.kinds.includes('finished')} onChange={v => void toggleKinds(['finished'], v)} label="A job finished" hint="You marked it complete, or its pull request was closed." />
            </div>
            <label className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[13px] font-medium text-ink-900">
              Whose jobs
              <Select size="sm" aria-label="Which jobs" className="w-40" value={settings.scope} onChange={e => void save({ scope: e.target.value as 'mine' | 'all' })}>
                <option value="mine">jobs I created</option>
                <option value="all">every job</option>
              </Select>
            </label>
            <p className="mt-1.5 text-xs leading-5 text-ink-500">The bell always lists every waiting job.</p>
          </fieldset>

          {note && <p role="status" className="rounded-md border border-ink-200 bg-ink-50 px-3 py-2 text-sm text-ink-900">{note}</p>}
          <ErrorText error={error} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
