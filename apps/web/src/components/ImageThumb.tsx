import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from './shadcn/dialog';

const revoke = (url: string) => { if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url); };

/**
 * An image the page cannot load by address (it needs the token): a thumbnail of the object URL `load` makes, opening
 * full size in a dialog. The URL is released when the thumbnail goes.
 */
export function ImageThumb({ name, title = name, load, className = 'size-20' }: { name: string; title?: string; load: () => Promise<string>; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    let gone = false;
    let made: string | null = null;
    loader.current().then(u => { if (gone) revoke(u); else { made = u; setUrl(u); } }, () => { if (!gone) setFailed(true); });
    return () => { gone = true; if (made) revoke(made); };
  }, [name]);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button type="button" aria-label={`Open ${name}`} title={title} disabled={!url}
          className={`block flex-none overflow-hidden rounded-md border border-ink-200 bg-ink-100 text-[11px] text-ink-500 ${className}`}>
          {url ? <img src={url} alt={name} className="size-full object-cover" /> : failed ? 'not found' : ''}
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-[min(96vw,1200px)] sm:max-w-[min(96vw,1200px)]">
        <DialogTitle className="truncate text-sm">{name}</DialogTitle>
        {url && <img src={url} alt="" className="max-h-[80vh] w-full object-contain" />}
      </DialogContent>
    </Dialog>
  );
}
