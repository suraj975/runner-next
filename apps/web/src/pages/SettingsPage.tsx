import { useEffect, useState } from 'react';
import { LinkRules } from '../components/LinkRules';
import { DomainSchema, isWildcardDomain } from '@runner-next/core';
import { api, type AllowedDomainListing } from '../lib/api';
import { Button, Card, ErrorText, PageHeader, Select, inputClass } from '../components/ui';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/shadcn/dialog';
import { AnotherDevice } from '../components/AnotherDevice';
import { Connections } from '../components/Connections';
import { SessionDefaults } from '../components/SkillsPicker';
import { DesktopAppCard } from '../components/DesktopApp';

const OFTEN_NEEDED = [
  { host: 'github.com', why: 'source and releases' },
  { host: 'raw.githubusercontent.com', why: 'files from GitHub' },
  { host: 'nodejs.org', why: 'Node downloads' },
  { host: 'developer.mozilla.org', why: 'web docs' },
  { host: 'pypi.org', why: 'Python packages' },
];

/** Sites where anyone can put a file or a text: code hosts, paste and file-sharing sites. Allowing one asks first. */
const UPLOAD_SITES = [
  'github.com', 'githubusercontent.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org', 'dev.azure.com',
  'pastebin.com', 'paste.ee', 'hastebin.com', 'transfer.sh', 'file.io', '0x0.st', 'webhook.site',
  'dropbox.com', 'drive.google.com', 'docs.google.com', 'storage.googleapis.com', 's3.amazonaws.com', 'blob.core.windows.net',
];
const takesUploads = (host: string) => UPLOAD_SITES.some(site => host === site || host.endsWith(`.${site}`));

const listed = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

/** A row of the table: a domain allowed in all repos, or one that some repos list in their own profiles. */
interface Row { host: string; repoIds: string[] | null; added: string }

function rowsOf(listing: AllowedDomainListing): Row[] {
  const shared = listing.shared.map(d => ({ host: d.host, repoIds: null, added: `by ${d.addedBy} · ${new Date(d.addedAt).toLocaleDateString()}` }));
  const own = new Map<string, string[]>();
  for (const r of listing.repos) for (const host of r.hosts) own.set(host, [...(own.get(host) ?? []), r.repoId]);
  const byHost = (a: { host: string }, b: { host: string }) => a.host.localeCompare(b.host);
  return [...shared.sort(byHost), ...[...own].map(([host, repoIds]) => ({ host, repoIds, added: 'in the repo profile' })).sort(byHost)];
}

export function SettingsPage() {
  const [listing, setListing] = useState<AllowedDomainListing | null>(null);
  const [repos, setRepos] = useState<Array<{ id: string; name: string }>>([]);
  const [running, setRunning] = useState<Record<string, number>>({});
  const [host, setHost] = useState('');
  const [scope, setScope] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [allowing, setAllowing] = useState<{ host: string; repoId?: string } | null>(null);
  const [removing, setRemoving] = useState<Row | null>(null);

  const load = () => api.allowedDomains().then(setListing);
  useEffect(() => {
    load().catch(e => setError(message(e)));
    api.repos().then(setRepos).catch(() => {});
  }, []);

  const repoName = (id: string) => repos.find(r => r.id === id)?.name ?? id;
  const everyRepo = listing?.repos.map(r => r.repoId) ?? [];

  const add = async (d: { host: string; repoId?: string }) => {
    setAllowing(null);
    setError(null);
    setNotice(null);
    try {
      await api.addAllowedDomain(d.host, d.repoId);
      setHost('');
      await load();
    } catch (e) {
      setError(message(e));
    }
  };
  const ask = (d: { host: string; repoId?: string }) => {
    if (isWildcardDomain(d.host) || takesUploads(d.host)) setAllowing(d);
    else void add(d);
  };
  const submit = () => {
    const parsed = DomainSchema.safeParse(host);
    if (!parsed.success) { setError(parsed.error.issues[0]!.message); return; }
    ask({ host: parsed.data, ...(scope ? { repoId: scope } : {}) });
  };

  const askRemove = (row: Row) => {
    setRemoving(row);
    // Counted when asked, so the number is of now.
    api.jobs().then(({ jobs }) => {
      const count: Record<string, number> = {};
      for (const j of jobs) if (j.status === 'running') count[j.repoId] = (count[j.repoId] ?? 0) + 1;
      setRunning(count);
    }).catch(() => {});
  };
  const remove = async (row: Row) => {
    setRemoving(null);
    setError(null);
    setNotice(null);
    try {
      if (row.repoIds) for (const repoId of row.repoIds) await api.removeAllowedDomain(row.host, repoId);
      else {
        const { stillAllowedIn } = await api.removeAllowedDomain(row.host);
        if (stillAllowedIn.length > 0) {
          setNotice(`${row.host} is no longer allowed in all repos. ${listed(stillAllowedIn.map(repoName))} still ${stillAllowedIn.length === 1 ? 'allows' : 'allow'} it, from ${stillAllowedIn.length === 1 ? 'its' : 'their'} own profile.`);
        }
      }
    } catch (e) {
      setError(message(e));
    }
    await load().catch(e => setError(message(e)));
  };

  const rows = listing ? rowsOf(listing) : [];
  const offered = OFTEN_NEEDED.filter(o => !listing?.shared.some(d => d.host === o.host));
  const scopeText = (row: Row) => row.repoIds ? row.repoIds.map(repoName).join(', ') : 'All repos';
  const affected = removing ? removing.repoIds ?? everyRepo : [];
  const runningNow = affected.reduce((n, id) => n + (running[id] ?? 0), 0);
  const keeping = removing && !removing.repoIds ? (listing?.repos ?? []).filter(r => r.hosts.includes(removing.host)).map(r => r.repoId) : [];

  return (
    <div className="space-y-4">
      <PageHeader title="Settings" />
      <Connections />
      <LinkRules />
      <SessionDefaults />
      <DesktopAppCard />
      <Card title="Sign in another device" description="A link that signs a phone or another browser in as you, without a token.">
        <AnotherDevice origin={window.location.origin} />
      </Card>
      <Card title="Allowed domains" description="The sites an agent's commands may reach from the sandbox. Anything not listed here is refused.">
        <form aria-label="Add a domain" className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_14rem_auto] sm:items-end" onSubmit={e => { e.preventDefault(); submit(); }}>
          <label className="block text-xs font-medium text-ink-600">Domain
            <input aria-label="Domain" className={`${inputClass} mt-1 h-9 font-mono`} value={host} placeholder="learn.microsoft.com" autoComplete="off" autoCapitalize="none" spellCheck={false}
              onChange={e => { setHost(e.target.value); setError(null); }} />
          </label>
          <label className="block text-xs font-medium text-ink-600">Allowed in
            <Select aria-label="Allowed in" className="mt-1 w-full" value={scope} onChange={e => setScope(e.target.value)}>
              <option value="">All repos</option>
              {repos.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </label>
          <Button tone="primary" type="submit" className="h-9 px-3.5" disabled={!host.trim()}>Add domain</Button>
        </form>
        <div className="mt-2 space-y-2">
          <ErrorText error={error} />
          {notice && <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-700">{notice}</p>}
        </div>

        {listing && rows.length === 0 && (
          <p className="mt-4 rounded-lg border border-dashed border-ink-300 px-3.5 py-3 text-[13px] text-ink-500">No domain is allowed: an agent's commands reach no site.</p>
        )}
        {rows.length > 0 && (
          <div className="mt-4 overflow-x-auto rounded-lg border border-ink-200">
            <table aria-label="Allowed domains" className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-ink-200 text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">
                  <th scope="col" className="px-3.5 py-2 font-semibold">Domain</th>
                  <th scope="col" className="px-3.5 py-2 font-semibold">Allowed in</th>
                  <th scope="col" className="hidden px-3.5 py-2 font-semibold sm:table-cell">Added</th>
                  <th scope="col" className="px-3.5 py-2"><span className="sr-only">Remove</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-200">
                {rows.map(row => (
                  <tr key={`${row.repoIds ? 'own' : 'all'}/${row.host}`}>
                    <td className="px-3.5 py-2.5 font-mono text-ink-900 [overflow-wrap:anywhere]">{row.host}</td>
                    <td className="px-3.5 py-2.5">
                      <span className={`inline-flex min-h-6 items-center rounded-md px-2 py-0.5 text-xs ${row.repoIds ? 'border border-ink-200 bg-ink-50 text-ink-700' : 'bg-emerald-50 font-medium text-emerald-700'}`}>{scopeText(row)}</span>
                    </td>
                    <td className="hidden px-3.5 py-2.5 text-xs text-ink-500 sm:table-cell">{row.added}</td>
                    <td className="px-3.5 py-2.5 text-right">
                      <Button tone="danger" aria-label={`Remove ${row.host} from ${row.repoIds ? scopeText(row) : 'all repos'}`} onClick={() => askRemove(row)}>Remove</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs leading-5 text-ink-500">
          {rows.length} {rows.length === 1 ? 'domain' : 'domains'} · a change applies to the next phase that starts, with no restart; a running phase keeps its list.
          A host name only: no <code>https://</code>, no path. <code>*.example.com</code> allows the sites under example.com; add <code>example.com</code> as
          well for the name itself (a Codex job reaches the name with the wildcard alone). The list is for the commands an agent runs, not for web search or MCP servers.
        </p>

        {offered.length > 0 && (
          <div role="group" aria-label="Often needed" className="mt-5 border-t border-ink-200 pt-4">
            <h3 className="text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">Often needed</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              {offered.map(o => (
                <button key={o.host} type="button" aria-label={`Allow ${o.host} in all repos`} onClick={() => ask({ host: o.host })}
                  className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-ink-300 bg-white px-2.5 py-1 text-xs text-ink-700 transition-colors hover:border-ink-400 hover:bg-ink-50">
                  <span aria-hidden className="text-brand-text">+</span><span className="font-mono text-ink-900">{o.host}</span><span className="text-ink-500">{o.why}</span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-ink-500">One click allows it in all repos. A domain already allowed there is not offered.</p>
          </div>
        )}
      </Card>

      {allowing && (
        <Dialog open onOpenChange={o => { if (!o) setAllowing(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Allow {allowing.host}?</DialogTitle>
              <DialogDescription>
                {isWildcardDomain(allowing.host)
                  ? `It allows every site under ${allowing.host.slice(2)}. An agent could send code from the working copy to any of them.`
                  : `Anyone can upload to ${allowing.host}. An agent could send code from the working copy there.`}
                {' '}It would be allowed in {allowing.repoId ? repoName(allowing.repoId) : 'all repos'}.
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setAllowing(null)}>Leave it out</Button>
              <Button tone="primary" onClick={() => void add(allowing)}>Allow domain</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {removing && (
        <Dialog open onOpenChange={o => { if (!o) setRemoving(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Remove {removing.host}?</DialogTitle>
              <DialogDescription>
                {removing.repoIds ? `Allowed in ${listed(affected.map(repoName))}.` : `Allowed in all ${affected.length} repos: ${listed(affected.map(repoName))}.`}
                {' '}Their agents' commands are refused there from the next phase on.
                {' '}{runningNow === 0 ? 'None of their jobs is running now.' : `${runningNow} of their jobs ${runningNow === 1 ? 'is' : 'are'} running now; a running phase keeps the domain until it ends.`}
                {keeping.length > 0 && ` ${listed(keeping.map(repoName))} ${keeping.length === 1 ? 'lists it in its own profile and keeps' : 'list it in their own profiles and keep'} it.`}
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setRemoving(null)}>Keep it</Button>
              <Button tone="danger" onClick={() => void remove(removing)}>Remove domain</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
