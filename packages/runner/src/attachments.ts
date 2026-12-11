import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attachmentFileName, attachmentListing, planAttachments, type AttachmentSource, type JobId, type ListedAttachment, type MessageAttachment } from '@runner-next/core';
import type { ControlPlaneClient } from './client.js';

export interface LocalAttachment { name: string; path: string; mimeType: string; kind: 'image' | 'text'; ticket: string; source: AttachmentSource }
export interface DownloadOutcome { downloaded: string[]; failed: Array<{ id: string; reason: string }> }

/**
 * Downloads the ticket's attachments that the plan keeps into `<jobDir>/attachments/` (outside the worktree) once per
 * job, through the control plane, which holds the Jira credentials. A failed download is skipped, and what was
 * downloaded or failed is reported so the Ticket tab can say so.
 */
export async function ensureAttachments(
  client: Pick<ControlPlaneClient, 'latestArtifact' | 'attachment'>, jobId: JobId, jobDir: string, log: (line: string) => void,
  report: (outcome: DownloadOutcome) => Promise<unknown>,
): Promise<LocalAttachment[]> {
  const dir = join(jobDir, 'attachments');
  const index = join(jobDir, 'attachments.json');
  if (existsSync(index)) return JSON.parse(readFileSync(index, 'utf8')) as LocalAttachment[];
  const ctx = await client.latestArtifact(jobId, 'ticket_context');
  if (!ctx) return [];
  const listed = (JSON.parse(ctx.content) as { attachments?: ListedAttachment[] }).attachments ?? [];
  const out: LocalAttachment[] = [];
  const outcome: DownloadOutcome = { downloaded: [], failed: [] };
  for (const a of planAttachments(listed)) {
    if (a.skipped) continue;
    try {
      const { data } = await client.attachment(jobId, a.id);
      mkdirSync(dir, { recursive: true });
      const path = join(dir, a.name!);
      writeFileSync(path, data);
      out.push({ name: a.name!, path, mimeType: a.mimeType, kind: a.kind!, ticket: a.ticket, source: a.source });
      outcome.downloaded.push(a.id);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      log(`attachment ${a.filename} (${a.id}) skipped: ${reason}`);
      outcome.failed.push({ id: a.id, reason });
    }
  }
  if (outcome.downloaded.length + outcome.failed.length > 0) await report(outcome);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(index, JSON.stringify(out, null, 2));
  return out;
}

/** The attachments an earlier phase downloaded for the job; none when no phase has run. */
export function savedAttachments(jobDir: string): LocalAttachment[] {
  const index = join(jobDir, 'attachments.json');
  return existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')) as LocalAttachment[] : [];
}

/** The job's folder the agent session may read: the ticket's files, and under `messages/` the operator's. Never in the worktree. */
export function attachmentsDir(jobDir: string): string {
  const dir = join(jobDir, 'attachments');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Downloads the files the operator sent with a message into `<jobDir>/attachments/messages/` and returns the text that
 * ends what the agent receives; null when there are none. A failed download is logged and named in that text.
 */
export async function fetchMessageFiles(
  client: Pick<ControlPlaneClient, 'upload'>, jobId: JobId, jobDir: string, files: MessageAttachment[] | undefined, log: (line: string) => void,
): Promise<string | null> {
  if (!files?.length) return null;
  const dir = join(attachmentsDir(jobDir), 'messages');
  mkdirSync(dir, { recursive: true });
  const listed: Array<{ attachment: MessageAttachment; path?: string; error?: string }> = [];
  for (const f of files) {
    const path = join(dir, `${attachmentFileName(f.id)}-${attachmentFileName(f.name)}`);
    try {
      if (!existsSync(path)) writeFileSync(path, await client.upload(jobId, f.id));
      listed.push({ attachment: f, path });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      log(`job ${jobId}: the operator's file ${f.name} (${f.id}) could not be downloaded: ${reason}`);
      listed.push({ attachment: f, error: reason });
    }
  }
  return attachmentListing(listed);
}

/** The operator's text followed by the list of their files. */
export function withFiles(text: string, files: string | null): string {
  if (!files) return text;
  return text.trim() ? `${text}\n\n${files}` : files;
}
