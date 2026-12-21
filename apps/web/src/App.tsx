import { useEffect, useState, type ReactNode } from 'react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './components/shadcn/sheet';
import { api, defaultControlPlaneUrl, loadSettings, request, saveSettings, type Settings } from './lib/api';
import { replace, useRoute, type Route } from './lib/router';
import { signInWithCode } from './lib/sign-in';
import { useTheme, type ThemePref } from './lib/theme';
import { BoardPage } from './pages/BoardPage';
import { JobPage } from './pages/JobPage';
import { KeyPage } from './pages/KeyPage';
import { NewJobPage } from './pages/NewJobPage';
import { ReposPage } from './pages/ReposPage';
import { SkillsPage } from './pages/SkillsPage';
import { LessonsPage } from './pages/LessonsPage';
import { McpServersPage } from './pages/McpServersPage';
import { RunnersPage } from './pages/RunnersPage';
import { SettingsPage } from './pages/SettingsPage';
import { DashboardPage } from './pages/DashboardPage';
import { SessionsPage } from './pages/SessionsPage';
import { Button, Chevron, ErrorText, inputClass } from './components/ui';
import { NotificationBell } from './components/NotificationBell';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from './components/shadcn/dropdown-menu';

const icon = (d: string) => <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;

/** A phone's bar holds four pages and More; the rest are in the drawer. */
const PHONE_TABS = 4;

const NAV: Array<{ href: string; label: string; page: Route['page']; icon: ReactNode }> = [
  { href: '#/', label: 'Board', page: 'board', icon: icon('M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v6h-4z') },
  { href: '#/sessions', label: 'Sessions', page: 'sessions', icon: icon('M4 5h16v11H9l-5 4zM8 9h8M8 12h5') },
  { href: '#/dashboard', label: 'Dashboard', page: 'dashboard', icon: icon('M4 20V10M10 20V4M16 20v-7M22 20H2') },
  { href: '#/new', label: 'New job', page: 'new', icon: icon('M12 5v14M5 12h14') },
  { href: '#/repos', label: 'Repos', page: 'repos', icon: icon('M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9') },
  { href: '#/skills', label: 'Skills', page: 'skills', icon: icon('M12 3l2.5 5.5L20 9l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-.5z') },
  { href: '#/lessons', label: 'Lessons', page: 'lessons', icon: icon('M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2zM4 19V5M9 7h6M9 11h6') },
  { href: '#/mcp-servers', label: 'Connectors', page: 'mcp', icon: icon('M9 3v4M15 3v4M7 7h10v4a5 5 0 0 1-10 0zM12 16v5') },
  { href: '#/runners', label: 'Runners', page: 'runners', icon: icon('M4 5h16v10H4zM8 19h8M12 15v4') },
  { href: '#/settings', label: 'Settings', page: 'settings', icon: icon('M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4') },
];

export function App() {
  const [settings, setSettings] = useState<Settings | null>(loadSettings);
  const route = useRoute();
  const [theme, setTheme] = useTheme();
  const [more, setMore] = useState(false);
  const [notifications, setNotifications] = useState(false);

  const [lessonsWaiting, setLessonsWaiting] = useState(0);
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

  // Counted again on every page change, so a lesson kept or proposed shows in the bar soon after.
  useEffect(() => {
    if (!settings) return;
    let live = true;
    api.lessons({ state: 'proposed' }).then(l => { if (live) setLessonsWaiting(l.length); }).catch(() => {});
    return () => { live = false; };
  }, [settings, route]);

  if (code && !codeError) return <p className="p-6 text-sm text-ink-500">Signing in…</p>;
  if (!settings || codeError) return <SignIn error={codeError} onSignedIn={s => { saveSettings(s); setSettings(s); setCodeError(null); replace('/'); }} />;
  const active = (page: Route['page']) => route.page === page || (page === 'board' && route.page === 'job');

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
          <nav className="hidden items-center gap-0.5 md:flex">
            {NAV.map(n => (
              <a key={n.page} href={n.href} aria-current={active(n.page) ? 'page' : undefined}
                className={`rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors ${active(n.page) ? 'bg-ink-100 text-ink-900' : 'text-ink-500 hover:text-ink-900'}`}>
                {n.label}{n.page === 'lessons' && lessonsWaiting > 0 && <span aria-label={`${lessonsWaiting} waiting`} className="ml-1.5 rounded-full bg-amber-100 px-1.5 text-[11px] font-semibold text-amber-700">{lessonsWaiting}</span>}
              </a>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <NotificationBell settingsOpen={notifications} onSettingsOpen={setNotifications} />
            <AccountMenu url={settings.url} theme={theme} onTheme={setTheme} onNotifications={() => setNotifications(true)} onSignOut={signOut} />
          </div>
        </div>
      </header>
      <main className={wide ? '' : 'mx-auto w-full max-w-[1200px] px-4 pt-6 pb-24 sm:px-6 sm:pt-8 md:pb-10'}>
        {route.page === 'board' && <BoardPage query={route.q} />}
        {route.page === 'job' && <JobPage key={route.id} id={route.id} {...(route.file ? { file: route.file } : {})} />}
        {route.page === 'sessions' && <SessionsPage id={route.id} file={route.file} />}
        {route.page === 'dashboard' && <DashboardPage />}
        {route.page === 'key' && <KeyPage key={route.key} ticketKey={route.key} />}
        {route.page === 'new' && <NewJobPage key={route.ticket} ticket={route.ticket} />}
        {route.page === 'repos' && <ReposPage />}
        {route.page === 'skills' && <SkillsPage />}
        {route.page === 'lessons' && <LessonsPage />}
        {route.page === 'mcp' && <McpServersPage />}
        {route.page === 'runners' && <RunnersPage />}
        {route.page === 'settings' && <SettingsPage />}
      </main>
      {route.page !== 'job' && (
        <nav aria-label="Pages" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-ink-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
          {NAV.slice(0, PHONE_TABS).map(n => (
            <a key={n.page} href={n.href} aria-current={active(n.page) ? 'page' : undefined}
              className={`flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium ${active(n.page) ? 'text-brand-text' : 'text-ink-500'}`}>
              {n.icon}{n.label}
            </a>
          ))}
          {(() => {
            const inMore = NAV.slice(PHONE_TABS).find(n => active(n.page));
            return (
              <button onClick={() => setMore(true)} aria-current={inMore ? 'page' : undefined}
                className={`flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium ${inMore ? 'text-brand-text' : 'text-ink-500'}`}>
                {icon('M4 6h16M4 12h16M4 18h16')}{inMore?.label ?? 'More'}
              </button>
            );
          })()}
        </nav>
      )}
      <Sheet open={more} onOpenChange={setMore}>
        <SheetContent side="bottom" className="rounded-t-2xl pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
          <SheetHeader><SheetTitle>More</SheetTitle><SheetDescription className="sr-only">Other pages and the theme</SheetDescription></SheetHeader>
          <div className="space-y-5 px-4">
            <div className="overflow-hidden rounded-xl border border-ink-200">
              {NAV.slice(PHONE_TABS).map(n => (
                <a key={n.page} href={n.href} onClick={() => setMore(false)} aria-current={active(n.page) ? 'page' : undefined}
                  className={`flex min-h-12 items-center gap-3 border-b border-ink-200 px-4 text-[15px] last:border-b-0 ${active(n.page) ? 'bg-brand-soft text-brand-text' : 'text-ink-900'}`}>
                  {n.icon}{n.label}
                </a>
              ))}
            </div>
            <section aria-label="Theme" className="space-y-2">
              <h3 className="text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">Theme</h3>
              <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-1 rounded-lg bg-ink-100 p-1">
                {THEMES.map(t => (
                  <button key={t.id} role="radio" aria-checked={theme === t.id} onClick={() => setTheme(t.id)}
                    className={`h-9 rounded-md text-[13px] font-medium ${theme === t.id ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-600'}`}>{t.label}</button>
                ))}
              </div>
            </section>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

const THEMES: Array<{ id: ThemePref; label: string; icon: string }> = [
  { id: 'system', label: 'System', icon: 'M4 5h16v11H4zM8 20h8M12 16v4' },
  { id: 'light', label: 'Light', icon: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6 4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z' },
  { id: 'dark', label: 'Dark', icon: 'M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z' },
];

/** Who is signed in where, the theme, and signing out, behind one button instead of loose text in the bar. */
function AccountMenu({ url, theme, onTheme, onNotifications, onSignOut }: { url: string; theme: ThemePref; onTheme: (t: ThemePref) => void; onNotifications: () => void; onSignOut: () => void }) {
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
        <DropdownMenuLabel className="text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={v => onTheme(v as ThemePref)}>
          {THEMES.map(t => (
            <DropdownMenuRadioItem key={t.id} value={t.id}>
              <svg viewBox="0 0 24 24" className="size-4 text-ink-500" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={t.icon} /></svg>
              {t.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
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
