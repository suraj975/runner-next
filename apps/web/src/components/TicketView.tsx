import { SKIP_REASONS, attachmentOrigin, type PlannedAttachment } from '@runner-next/core';
import { TOOLS } from '../lib/ticket-tools';
import type { TicketToolId } from '../lib/api';
import { Markdown } from './Markdown';
import { Section } from './ui';

interface Comment { author: string; created: string; body: string }
interface Child { key: string; summary: string; type: string; status: string; description: string; acceptanceCriteria: string; comments: Comment[] }
interface Context {
  /** Absent for a task without a ticket, whose context holds only the files the operator added on New job. */
  key?: string;
  /** Absent for Jira. */
  tool?: TicketToolId;
  url: string; summary: string; type: string; status: string; priority: string;
  description: string; acceptanceCriteria: string; comments: Comment[];
  /** `acceptanceCriteria` and `links`: absent in a context fetched before they were read. */
  parent: { key: string; summary: string; type: string; description: string; acceptanceCriteria?: string; comments: Comment[] } | null;
  links?: Array<{ key: string; relation: string; summary: string; type: string; status: string }>;
  children: Child[];
  /** Absent in a context fetched before the cap was reported. */
  moreChildren?: Array<{ key: string; summary: string }>;
  attachments: PlannedAttachment[];
}

function parse(json: string | null): Context | null {
  try { return json ? JSON.parse(json) as Context : null; } catch { return null; }
}

function Comments({ comments }: { comments: Comment[] }) {
  if (!comments.length) return null;
  return (
    <ul className="space-y-3">
      {comments.map((c, i) => (
        <li key={i} className="rounded-md border border-ink-200 p-3 text-sm">
          <p className="mb-1 text-xs text-ink-500"><span className="font-medium text-ink-700">{c.author}</span> · {c.created.slice(0, 10)}</p>
          <Markdown text={c.body} />
        </li>
      ))}
    </ul>
  );
}

function Text({ title, text }: { title: string; text: string }) {
  return text.trim() ? <Section title={title}><div className="text-sm text-ink-900"><Markdown text={text} /></div></Section> : null;
}

/** What the runner reported about the planned downloads: attachment ids downloaded, and those that failed with why. */
export interface Downloads { downloaded: string[]; failed: Array<{ id: string; reason: string }>; noText?: string[] }

function DownloadStatus({ id, document, downloads }: { id: string; document: boolean; downloads: Downloads | null }) {
  const failed = downloads?.failed.find(f => f.id === id);
  if (failed) return <span className="rounded-full bg-rose-50 px-2 py-px text-rose-700">Failed to download: {failed.reason}</span>;
  if (downloads?.downloaded.includes(id) && document && downloads.noText?.includes(id)) {
    return <span className="rounded-full bg-amber-50 px-2 py-px text-amber-800">Downloaded · no text in it (a scan?)</span>;
  }
  if (downloads?.downloaded.includes(id)) return <span className="rounded-full bg-emerald-50 px-2 py-px text-emerald-700">Downloaded{document ? ' · text read' : ''}</span>;
  return <span className="rounded-full bg-ink-100 px-2 py-px text-ink-600">Not downloaded yet</span>;
}

function Attachments({ attachments, downloads }: { attachments: PlannedAttachment[]; downloads: Downloads | null }) {
  if (attachments.length === 0) return null;
  const ordered = [...attachments.filter(a => a.source === 'operator'), ...attachments.filter(a => a.source !== 'operator')];
  return (
    <Section title="Attachments">
      <ul className="divide-y divide-ink-200 rounded-lg border border-ink-200 text-xs">
        {ordered.map(a => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <span className="min-w-0 flex-1 truncate font-mono text-ink-900">{a.filename}</span>
            {a.source === 'operator'
              ? <span className="rounded-full bg-brand-soft px-2 py-px font-medium text-brand-text">Added by you</span>
              : <span className="text-ink-500">from {attachmentOrigin(a)}</span>}
            {a.skipped
              ? <span className="rounded-full bg-ink-100 px-2 py-px text-ink-600">Skipped: {SKIP_REASONS[a.skipped]}</span>
              : <DownloadStatus id={a.id} document={a.kind === 'document'} downloads={downloads} />}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The ticket as read from its tool: the ticket, its parent and sub-tasks, and which attachments reached the agent. */
export function TicketView({ context, text, downloads = null }: { context: string | null; text: string | null; downloads?: Downloads | null }) {
  const t = parse(context);
  if (!t?.key) {
    return (
      <div className="space-y-6">
        {text
          ? <div className="text-sm text-ink-900"><Markdown text={text} /></div>
          : <p className="py-10 text-center text-sm text-ink-500">No ticket text for this job.</p>}
        {t && <Attachments attachments={t.attachments} downloads={downloads} />}
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <header>
        <h2 className="text-base font-semibold text-ink-900">{t.key}: {t.summary}</h2>
        <p className="text-xs text-ink-500">{[t.type, t.status, t.priority ? `priority ${t.priority}` : t.tool ? '' : 'priority none'].filter(Boolean).map(x => `${x} · `)}<a href={t.url} target="_blank" rel="noreferrer" className="underline">open in {TOOLS[t.tool ?? 'jira'].name}</a></p>
      </header>
      <Text title="Description" text={t.description} />
      <Text title="Acceptance criteria" text={t.acceptanceCriteria} />
      {t.comments.length > 0 && <Section title={`Comments (${t.comments.length})`}><Comments comments={t.comments} /></Section>}
      {t.parent && (
        <Section title={`Parent ${t.parent.key}`}>
          <p className="mb-1 text-sm font-medium text-ink-900">{t.parent.summary} <span className="font-normal text-ink-500">· {t.parent.type}</span></p>
          {t.parent.description.trim() && <div className="text-sm text-ink-700"><Markdown text={t.parent.description} /></div>}
          {t.parent.acceptanceCriteria?.trim() && <div className="mt-3 text-sm"><p className="text-xs font-medium text-ink-500">Acceptance criteria</p><Markdown text={t.parent.acceptanceCriteria} /></div>}
          {t.parent.comments.length > 0 && <div className="mt-3"><Comments comments={t.parent.comments} /></div>}
        </Section>
      )}
      {t.links && t.links.length > 0 && (
        <Section title="Linked tickets">
          <ul className="space-y-1 text-sm text-ink-700">
            {t.links.map(l => <li key={`${l.key}-${l.relation}`}><span className="font-medium text-ink-900">{l.key}</span>{[l.relation, l.type, l.status].filter(Boolean).map(x => ` · ${x}`).join('')}: {l.summary}</li>)}
          </ul>
        </Section>
      )}
      {t.children.map(c => (
        <section key={c.key} aria-label={`Sub-task ${c.key}`} className="space-y-2 rounded-lg border border-ink-200 p-3">
          <h3 className="text-sm font-medium text-ink-900">{c.key}: {c.summary} <span className="font-normal text-ink-500">· {c.type} · {c.status}</span></h3>
          {c.description.trim() && <div className="text-sm text-ink-700"><Markdown text={c.description} /></div>}
          {c.acceptanceCriteria.trim() && <div className="text-sm"><p className="text-xs font-medium text-ink-500">Acceptance criteria</p><Markdown text={c.acceptanceCriteria} /></div>}
          <Comments comments={c.comments} />
        </section>
      ))}
      {t.moreChildren && t.moreChildren.length > 0 && (
        <p className="rounded-lg border border-dashed border-ink-300 px-3 py-2 text-sm text-ink-600">
          {t.moreChildren.length} more {t.moreChildren.length === 1 ? 'sub-task' : 'sub-tasks'} not read: {t.moreChildren.map(c => c.summary ? `${c.key} (${c.summary})` : c.key).join(', ')}
        </p>
      )}
      <Attachments attachments={t.attachments} downloads={downloads} />
    </div>
  );
}
