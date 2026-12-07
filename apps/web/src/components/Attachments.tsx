import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { MESSAGE_ATTACHMENT_ACCEPT, messageAttachmentProblem } from '@runner-next/core';
import { Tooltip, TooltipContent, TooltipTrigger } from './shadcn/tooltip';

export interface PendingFile { key: string; file: File; url: string | null }

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const objectUrl = (f: File) => f.type.startsWith('image/') && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(f) : null;
const release = (p: PendingFile) => { if (p.url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(p.url); };

/**
 * Screenshots and text files the operator picks, pastes or drops, checked as the control plane will, then uploaded
 * before what they go with. A file uploaded once keeps its id, so a retry after a refusal does not upload it again.
 */
export function useAttachments({ limit, tooMany, upload }: { limit: number; tooMany: string; upload?: (file: File) => Promise<string> }) {
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const uploaded = useRef(new Map<string, string>());
  const counter = useRef(0);
  const current = useRef(files);
  current.current = files;
  useEffect(() => () => current.current.forEach(release), []);

  const add = (list: File[]) => {
    if (list.length === 0) return;
    let room = limit - current.current.length;
    const added: PendingFile[] = [];
    let refused: string | null = null;
    for (const raw of list) {
      // A screenshot pasted from some apps comes without a name.
      const file = raw.name ? raw : new File([raw], `pasted-${Date.now()}.${raw.type.split('/')[1] ?? 'png'}`, { type: raw.type });
      const bad = messageAttachmentProblem({ name: file.name, type: file.type, size: file.size });
      if (bad) { refused = bad.message; continue; }
      if (room <= 0) { refused = tooMany; continue; }
      room--;
      added.push({ key: `f${++counter.current}`, file, url: objectUrl(file) });
    }
    setProblem(refused);
    if (added.length) setFiles(fs => [...fs, ...added]);
  };

  const remove = (key: string) => {
    const gone = current.current.find(f => f.key === key);
    if (gone) release(gone);
    uploaded.current.delete(key);
    setFiles(fs => fs.filter(f => f.key !== key));
  };

  /** The ids of all the files, uploading those not uploaded yet; null when one failed, with why in `problem`. */
  const uploadAll = async (progress: (line: string) => void): Promise<string[] | null> => {
    const sending = current.current;
    const ids: string[] = [];
    for (const [i, f] of sending.entries()) {
      let id = uploaded.current.get(f.key);
      if (!id) {
        progress(`Uploading ${i + 1} of ${sending.length}…`);
        try {
          id = await upload!(f.file);
        } catch (e) {
          setProblem(`${f.file.name} was not uploaded: ${e instanceof Error ? e.message : String(e)}`);
          return null;
        }
        uploaded.current.set(f.key, id);
      }
      ids.push(id);
    }
    return ids;
  };

  const clear = () => {
    current.current.forEach(release);
    uploaded.current.clear();
    setFiles([]);
  };

  const onPaste = (e: ClipboardEvent) => {
    const pasted = [...(e.clipboardData?.files ?? [])];
    if (!upload || pasted.length === 0) return;
    e.preventDefault();
    add(pasted);
  };

  /** Props that make an element take dropped files while `enabled`. */
  const dropTarget = (enabled: boolean) => upload ? {
    'data-dropzone': '',
    onDragOver: (e: DragEvent) => {
      if (!enabled || ![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: DragEvent) => {
      setDragging(false);
      if (!enabled) return;
      e.preventDefault();
      add([...(e.dataTransfer?.files ?? [])]);
    },
  } : {};

  return { files, problem, setProblem, dragging, add, remove, uploadAll, clear, onPaste, dropTarget };
}

const paperclip = (
  <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" /></svg>
);

/** The hidden file picker and the paperclip that opens it; with `label`, a button with text instead of the round icon. */
export function AttachButton({ onPick, disabled, label, className = '' }: { onPick: (files: File[]) => void; disabled: boolean; label?: string; className?: string }) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={picker} type="file" multiple accept={MESSAGE_ATTACHMENT_ACCEPT} aria-label="Choose files" className="hidden"
        onChange={e => { onPick([...(e.target.files ?? [])]); e.target.value = ''; }} />
      {label
        ? (
          <button type="button" aria-label="Attach files" disabled={disabled} onClick={() => picker.current?.click()}
            className={`inline-flex h-9 items-center justify-center gap-2 rounded-md border border-ink-300 bg-white px-3 text-[13px] font-medium text-ink-900 hover:bg-ink-50 disabled:opacity-40 ${className}`}>
            {paperclip}{label}
          </button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label="Attach files" disabled={disabled} onClick={() => picker.current?.click()}
                className={`flex size-7 shrink-0 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100 hover:text-ink-900 disabled:opacity-40 ${className}`}>
                {paperclip}
              </button>
            </TooltipTrigger>
            <TooltipContent>Attach screenshots or text files (or paste, or drop them here)</TooltipContent>
          </Tooltip>
        )}
    </>
  );
}

/** Each file as a chip: an image's thumbnail or a file icon, the name, the size, and a remove button. */
export function AttachmentChips({ files, disabled, onRemove }: { files: PendingFile[]; disabled: boolean; onRemove: (key: string) => void }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Attached files" className="flex flex-wrap gap-1.5">
      {files.map(f => (
        <li key={f.key} className="flex max-w-full items-center gap-1.5 rounded-lg border border-ink-200 bg-ink-50 py-1 pr-1 pl-1 text-xs text-ink-700">
          {f.url
            ? <img src={f.url} alt="" className="size-8 shrink-0 rounded object-cover" />
            : <svg viewBox="0 0 24 24" className="size-4 shrink-0 text-ink-500" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 3h9l4 4v14H6zM14 3v5h5" /></svg>}
          <span className="min-w-0 truncate font-medium" title={f.file.name}>{f.file.name}</span>
          <span className="shrink-0 text-ink-500">{formatSize(f.file.size)}</span>
          <button type="button" aria-label={`Remove ${f.file.name}`} disabled={disabled} onClick={() => onRemove(f.key)}
            className="flex size-5 shrink-0 items-center justify-center rounded text-ink-500 hover:bg-ink-200 hover:text-ink-900 disabled:opacity-40">
            <svg viewBox="0 0 24 24" className="size-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </li>
      ))}
    </ul>
  );
}
