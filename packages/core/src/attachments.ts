import { z } from 'zod';
/**
 * Which ticket attachments reach the agent. The control plane records the plan in the ticket context for the UI; the
 * runner downloads the files it keeps, and writes a document's text beside it (plan 49).
 */
export const ATTACHMENT_LIMITS = { files: 24, imageBytes: 8 * 1024 * 1024, textBytes: 512 * 1024, documentBytes: 20 * 1024 * 1024 };

/** The most text kept from one document; the rest is cut with a last line saying so. */
export const DOCUMENT_TEXT_LIMIT = 512 * 1024;

/** `operator`: a file the operator attached on New job (plan 20 section 16). */
export type AttachmentSource = 'operator' | 'ticket' | 'child' | 'parent';
/** `pdf`: recorded by jobs created before PDFs were read (plan 49); no longer given. */
export type AttachmentSkip = 'too_big' | 'pdf' | 'unsupported' | 'cap_reached';
export type AttachmentKind = 'image' | 'text' | 'document';

export interface ListedAttachment { id: string; ticket: string; source: AttachmentSource; filename: string; mimeType: string; size: number }

export interface PlannedAttachment extends ListedAttachment {
  kind: AttachmentKind | null;
  /** The file name in the job's attachment folder, for a kept file. */
  name: string | null;
  skipped: AttachmentSkip | null;
}

const TEXT_TYPE = /^(text\/|application\/(json|xml|x-yaml|yaml)$)/;
// Jira often labels these application/octet-stream.
const TEXT_EXT = /\.(md|markdown|txt|json|ya?ml|csv)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOCUMENT_EXT = /\.(pdf|docx)$/i;

export function attachmentKind(filename: string, mimeType: string): AttachmentKind | null {
  if (mimeType === 'application/pdf' || mimeType === DOCX_TYPE || DOCUMENT_EXT.test(filename)) return 'document';
  if (mimeType.startsWith('image/') || IMAGE_EXT.test(filename)) return 'image';
  if (TEXT_TYPE.test(mimeType) || TEXT_EXT.test(filename)) return 'text';
  return null;
}

export const attachmentFileName = (s: string) => s.replace(/[^\w.-]+/g, '_').slice(0, 120);

/**
 * The operator's files first, so they count toward the cap ahead of Jira's. Names go to Jira's files first, so a
 * `[image: name]` in the ticket text still matches its file; an operator file whose name is taken gets a prefix.
 */
export function planAttachments(listed: ListedAttachment[]): PlannedAttachment[] {
  const ordered = [...listed.filter(a => a.source === 'operator'), ...listed.filter(a => a.source !== 'operator')];
  let kept = 0;
  const planned = ordered.map((a): PlannedAttachment => {
    const kind = attachmentKind(a.filename, a.mimeType);
    const skip = (skipped: AttachmentSkip): PlannedAttachment => ({ ...a, kind, name: null, skipped });
    if (!kind) return skip('unsupported');
    if (a.size > { image: ATTACHMENT_LIMITS.imageBytes, text: ATTACHMENT_LIMITS.textBytes, document: ATTACHMENT_LIMITS.documentBytes }[kind]) return skip('too_big');
    if (kept >= ATTACHMENT_LIMITS.files) return skip('cap_reached');
    kept++;
    return { ...a, kind, name: null, skipped: null };
  });
  const used = new Set<string>();
  for (const a of [...planned.filter(p => p.source !== 'operator'), ...planned.filter(p => p.source === 'operator')]) {
    if (a.skipped) continue;
    const base = attachmentFileName(a.filename);
    const prefixed = `${attachmentFileName(a.source === 'operator' ? 'from-you' : a.ticket)}-${base}`;
    const name = [base, prefixed].find(n => !used.has(n)) ?? `${attachmentFileName(a.id)}-${prefixed}`;
    used.add(name);
    a.name = name;
  }
  return planned;
}

export const SKIP_REASONS: Record<AttachmentSkip, string> = {
  too_big: 'too big',
  pdf: 'a PDF',
  unsupported: 'not an image, text or a PDF or Word document',
  cap_reached: `the ${ATTACHMENT_LIMITS.files}-file cap was reached`,
};

export function attachmentOrigin(a: { source: AttachmentSource; ticket: string }): string {
  if (a.source === 'operator') return 'you';
  return a.source === 'child' ? `sub-task ${a.ticket}` : `the ${a.source} ${a.ticket}`;
}

/** Files the operator attaches to what they send the agent from the chat box (plan 20 section 15). */
export const MESSAGE_ATTACHMENT_LIMITS = { perMessage: 6, imageBytes: 8 * 1024 * 1024, textBytes: 512 * 1024, documentBytes: 8 * 1024 * 1024 };

/** Files the operator attaches on New job, with the same kinds and sizes as the chat box. */
export const JOB_FILE_LIMIT = 12;

export const MESSAGE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
const MESSAGE_TEXT_TYPES: Record<string, string> = {
  md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', log: 'text/plain', csv: 'text/csv',
  json: 'application/json', yaml: 'application/yaml', yml: 'application/yaml',
};
/** What the file picker offers. */
export const MESSAGE_ATTACHMENT_ACCEPT = [...MESSAGE_IMAGE_TYPES, ...Object.keys(MESSAGE_TEXT_TYPES).map(e => `.${e}`), '.pdf', '.docx'].join(',');

const MESSAGE_DOCUMENT_TYPES: Record<string, string> = { pdf: 'application/pdf', docx: DOCX_TYPE };

export const MessageAttachmentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(200),
  kind: z.enum(['image', 'text', 'document']),
  size: z.number().int().nonnegative(),
  mimeType: z.string().min(1),
}).strict();

export type MessageAttachment = z.infer<typeof MessageAttachmentSchema>;

export const MessageAttachmentsSchema = z.array(MessageAttachmentSchema).max(MESSAGE_ATTACHMENT_LIMITS.perMessage);

const extension = (name: string) => /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';

/** The text file's type by its extension; null when the extension is not one the chat box takes. */
export function messageTextType(name: string): string | null {
  return MESSAGE_TEXT_TYPES[extension(name)] ?? null;
}

/** The document type by its extension: PDF or Word; null for anything else. */
export function messageDocumentType(name: string): string | null {
  return MESSAGE_DOCUMENT_TYPES[extension(name)] ?? null;
}

/** The file means to be an image, by its name or the type the browser gave it. */
export function claimsImage(name: string, type: string): boolean {
  return type.startsWith('image/') || IMAGE_EXT.test(name);
}

/** The image type the bytes start with: PNG, JPEG, GIF or WebP; null for anything else. */
export function imageTypeOf(b: Uint8Array): string | null {
  const at = (i: number, s: number[]) => s.every((x, j) => b[i + j] === x);
  const ascii = (s: string) => [...s].map(c => c.charCodeAt(0));
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at(0, ascii('GIF87a')) || at(0, ascii('GIF89a'))) return 'image/gif';
  if (at(0, ascii('RIFF')) && at(8, ascii('WEBP'))) return 'image/webp';
  return null;
}

const kb = (n: number) => n >= 1024 * 1024 ? `${n / (1024 * 1024)} MB` : `${n / 1024} kB`;

/** What is wrong with a file before its bytes are read: its kind by name and type, and its size. */
export function messageAttachmentProblem(f: { name: string; type: string; size: number }): { code: 'attachment_type' | 'attachment_too_large'; message: string } | null {
  const image = claimsImage(f.name, f.type);
  if (image && !(MESSAGE_IMAGE_TYPES as readonly string[]).includes(f.type) && !IMAGE_EXT.test(f.name)) {
    return { code: 'attachment_type', message: `${f.name}: only PNG, JPEG, GIF and WebP images can be attached` };
  }
  const document = !image && messageDocumentType(f.name) !== null;
  if (!image && !document && !messageTextType(f.name)) {
    return { code: 'attachment_type', message: `${f.name}: attach images (PNG, JPEG, GIF, WebP), text files (.md, .txt, .json, .yaml, .csv, .log) or PDF and Word (.pdf, .docx)` };
  }
  const [max, what] = image ? [MESSAGE_ATTACHMENT_LIMITS.imageBytes, 'an image'] : document ? [MESSAGE_ATTACHMENT_LIMITS.documentBytes, 'a document'] : [MESSAGE_ATTACHMENT_LIMITS.textBytes, 'a text file'];
  if (f.size > max) return { code: 'attachment_too_large', message: `${f.name} is larger than ${kb(max)}, the limit for ${what}` };
  return null;
}

/** The end of what the agent receives with the operator's files: where each one is, and those that could not be fetched. */
/** How a kept file is named to the agent; a document with where its text is, or that it has none. */
export function fileNote(kind: AttachmentKind, textPath?: string | null): string {
  if (kind !== 'document') return kind;
  return textPath ? `document; its text is in ${textPath}` : 'document; no text could be read from it';
}

export function attachmentListing(files: Array<{ attachment: MessageAttachment; path?: string; textPath?: string | null; error?: string }>): string {
  const lines = files.map(f => f.path
    ? `- ${f.path} (${fileNote(f.attachment.kind, f.textPath)})`
    : `- ${f.attachment.name} (${f.attachment.kind}) could not be downloaded: ${f.error ?? 'unknown error'}`);
  return `Attached files:\n${lines.join('\n')}\n\nRead the images and text files before you answer.`;
}

/** The session a message or an approval came from (board 43, plan 77); set only by the control plane. */
export interface MessageFromSession { id: string; title: string }
export const MessageFromSessionSchema = z.object({ id: z.string().min(1), title: z.string() }).strict();
