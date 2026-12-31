import { useEffect, useState, type ReactNode } from 'react';
import { defaultControlPlaneUrl, loadSettings, request, saveSettings, type Settings } from './lib/api';
import { replace, useRoute, type Route } from './lib/router';
import { useSettingsAttention } from './lib/settings-attention';
import { signInWithCode } from './lib/sign-in';
import { FindDialog } from './components/FindDialog';
import { ThemeMenu } from './components/ThemePicker';
import { BoardPage } from './pages/BoardPage';
import { JobPage } from './pages/JobPage';
import { KeyPage } from './pages/KeyPage';
import { NewJobPage } from './pages/NewJobPage';
import { SettingsPage } from './pages/SettingsPage';
import { DashboardPage } from './pages/DashboardPage';
import { SessionsPage } from './pages/SessionsPage';
import { Button, Chevron, ErrorText, inputClass } from './components/ui';
import { NotificationBell } from './components/NotificationBell';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from './components/shadcn/dropdown-menu';

const icon = (d: string) => <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;

type Item = { href: string; label: string; page: Route['page']; icon: ReactNode };
const NAV: Item[] = [
  { href: '#/', label: 'Jobs', page: 'board', icon: icon('M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01') },
  { href: '#/sessions', label: 'Sessions', page: 'sessions', icon: icon('M4 5h16v11H9l-5 4zM8 9h8M8 12h5') },
  { href: '#/dashboard', label: 'Dashboard', page: 'dashboard', icon: icon('M4 20V10M10 20V4M16 20v-7M22 20H2') },
];
const NEW: Item = { href: '#/new', label: 'New job', page: 'new', icon: icon('M12 5v14M5 12h14') };
const SETTINGS: Item = { href: '#/settings', label: 'Settings', page: 'settings', icon: icon('M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4') };
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

export function App() {
  const [settings, setSettings] = useState<Settings | null>(loadSettings);
  const route = useRoute();
  const [finding, setFinding] = useState(false);
  const [notifications, setNotifications] = useState(false);

  const [codeError, setCodeError] = useState<string | null>(null);
  const code = route.page === 'signIn' ? route.code : '';

  useEffect(() => {
    if (!code) return;
    let live = true;
    signInWithCode(code, loadSettings(), defaultControlPlaneUrl(window.location))
      .then(s => { if (!live) return; saveSettings(s); setSettings(s); replace('/'); })
      .catch(e => { if (live) setCodeError(String((e as Error).message ?? e)); });
    return () => { live = false; };
  }, [code]);

  const attention = useSettingsAttention(settings !== null, route);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // In a terminal ⌘K is the terminal's own.
      if (e.key.toLowerCase() !== 'k' || !(MAC ? e.metaKey : e.ctrlKey || e.metaKey) || (e.target instanceof HTMLElement && e.target.closest('.xterm'))) return;
      e.preventDefault();
      setFinding(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (code && !codeError) return <p className="p-6 text-sm text-ink-500">Signing in…</p>;
  if (!settings || codeError) return <SignIn error={codeError} onSignedIn={s => { saveSettings(s); setSettings(s); setCodeError(null); replace('/'); }} />;
  const active = (page: Route['page']) => route.page === page || (page === 'board' && route.page === 'job');

  const needs = Object.values(attention);
  const settingsName = needs.length ? `Settings: ${needs.join(', ')}` : 'Settings';
  const signOut = () => { saveSettings(null); setSettings(null); };
  // The job page and Sessions use the whole window.
  const wide = route.page === 'job' || route.page === 'sessions';

  return (
    <div className="min-h-dvh">
      <header className={`sticky top-0 z-30 h-14 border-b border-ink-200 bg-white/90 backdrop-blur ${route.page === 'job' ? 'hidden lg:block' : 'block'}`}>
        <div className={`flex h-full items-center gap-1 px-4 sm:px-6 ${wide ? '' : 'mx-auto max-w-[1200px]'}`}>
          <a href="#/" className="mr-4 flex items-center gap-2 text-[15px] font-semibold tracking-tight text-ink-900">
            <span className="flex size-7 items-center justify-center rounded-md bg-ink-900 text-[11px] font-semibold text-ink-50">RN</span>
            Runner Next
          </a>
          <nav aria-label="Main" className="hidden items-center gap-0.5 md:flex">
            {NAV.map(n => (
              <a key={n.page} href={n.href} aria-current={active(n.page) ? 'page' : undefined}
                className={`rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors ${active(n.page) ? 'bg-ink-100 text-ink-900' : 'text-ink-500 hover:text-ink-900'}`}>{n.label}</a>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <button type="button" aria-label="Find" onClick={() => setFinding(true)}
              className="flex h-8 items-center gap-2 rounded-md border border-ink-200 px-2 text-[13px] text-ink-500 transition-colors hover:border-ink-300 hover:text-ink-900 lg:w-52">
              <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
              <span className="hidden lg:block">Find</span><kbd className="ml-auto hidden font-mono text-[11px] lg:block">{MAC ? '⌘K' : 'Ctrl K'}</kbd>
            </button>
            <a href={NEW.href} aria-current={active('new') ? 'page' : undefined}
              className={`hidden h-8 items-center rounded-md border px-3 text-[13px] font-medium text-ink-900 transition-colors md:flex ${active('new') ? 'border-ink-400 bg-ink-100' : 'border-ink-300 hover:bg-ink-50'}`}>New job</a>
            <NotificationBell settingsOpen={notifications} onSettingsOpen={setNotifications} />
            <a href={SETTINGS.href} aria-label={settingsName} title={settingsName} aria-current={active('settings') ? 'page' : undefined}
              className={`relative hidden size-8 items-center justify-center rounded-md transition-colors md:flex ${active('settings') ? 'bg-ink-100 text-ink-900' : 'text-ink-500 hover:bg-ink-100 hover:text-ink-900'}`}>
              {SETTINGS.icon}{needs.length > 0 && <Dot />}
            </a>
            <AccountMenu url={settings.url} onNotifications={() => setNotifications(true)} onSignOut={signOut} />
          </div>
        </div>
      </header>
      <main className={wide ? '' : 'mx-auto w-full max-w-[1200px] px-4 pt-6 pb-24 sm:px-6 sm:pt-8 md:pb-10'}>
        {route.page === 'board' && <BoardPage query={route.q} />}
        {route.page === 'job' && <JobPage key={route.id} id={route.id} {...(route.file ? { file: route.file } : {})} />}
        {route.page === 'sessions' && <SessionsPage id={route.id} file={route.file} />}
        {route.page === 'dashboard' && <DashboardPage tab={route.tab} />}
        {route.page === 'key' && <KeyPage key={route.key} ticketKey={route.key} />}
        {route.page === 'new' && <NewJobPage key={route.ticket} ticket={route.ticket} />}
        {route.page === 'settings' && <SettingsPage section={route.section} attention={attention} />}
      </main>
      {route.page !== 'job' && (
        <nav aria-label="Pages" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-ink-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
          {[...NAV, NEW, SETTINGS].map(n => (
            <a key={n.page} href={n.href} aria-current={active(n.page) ? 'page' : undefined} aria-label={n === SETTINGS ? settingsName : undefined}
              className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium ${active(n.page) ? 'text-brand-text' : 'text-ink-500'}`}>
              {n.icon}{n.label}{n === SETTINGS && needs.length > 0 && <Dot />}
            </a>
          ))}
        </nav>
      )}
      {finding && <FindDialog onClose={() => setFinding(false)} />}
    </div>
  );
}

const Dot = () => <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-amber-500 ring-2 ring-white max-md:right-[calc(50%-14px)]" />;

/** Who is signed in where, the theme, and signing out, behind one button instead of loose text in the bar. */
function AccountMenu({ url, onNotifications, onSignOut }: { url: string; onNotifications: () => void; onSignOut: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Account"
        className="flex h-8 items-center gap-1.5 rounded-full border border-ink-200 px-1 pr-2 text-ink-600 transition-colors outline-none hover:bg-ink-100 focus-visible:ring-2 focus-visible:ring-brand data-[state=open]:border-ink-300 data-[state=open]:bg-ink-100">
        <span className="flex size-6 items-center justify-center rounded-full bg-ink-900 text-ink-50">
          <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0" /></svg>
        </span>
        <Chevron className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="font-normal">
          <span className="block text-xs text-ink-500">Signed in to</span>
          <span className="block truncate font-mono text-xs text-ink-900">{url}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <ThemeMenu />
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onNotifications}>Notification settings</DropdownMenuItem>
        <DropdownMenuItem onSelect={onSignOut}>Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SignIn({ onSignedIn, error: linkError = null }: { onSignedIn: (s: Settings) => void; error?: string | null }) {
  const [url, setUrl] = useState(() => defaultControlPlaneUrl(window.location));
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(linkError);
  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl border border-ink-200 bg-white p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-md bg-ink-900 text-xs font-semibold text-ink-50">RN</span>
          <h1 className="text-lg font-semibold tracking-tight">Sign in to Runner Next</h1>
        </div>
        <form className="space-y-3" onSubmit={async e => {
          e.preventDefault();
          const s = { url: url.trim(), token: token.trim() };
          try {
            await request('GET', '/jobs', undefined, s);
            onSignedIn(s);
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}>
          <label className="block text-xs font-medium text-ink-600">Control plane URL<input className={`${inputClass} mt-1`} value={url} onChange={e => setUrl(e.target.value)} /></label>
          <label className="block text-xs font-medium text-ink-600">User token<input className={`${inputClass} mt-1`} type="password" value={token} onChange={e => setToken(e.target.value)} placeholder="rn_u_…" /></label>
          <p className="text-xs text-ink-500">On the computer running Runner Next, run <code>npm run open</code> to sign this browser in without a token; another device gets a link from Settings. The sign-in is kept in this browser.</p>
          <ErrorText error={error} />
          <Button tone="primary" type="submit" className="w-full">Sign in</Button>
        </form>
      </div>
    </div>
  );
}
