import { basename, extname, join } from 'node:path';

/** A download's own name, with no folder in it; a page chooses the name, so it is never trusted as a path. */
export function safeName(filename: string): string {
  const name = basename(filename.replace(/\\/g, '/')).replace(/^\.+/, '');
  return name || 'download';
}

/** Where a download is written until it is complete: hidden, so nothing that lists the folder takes it for a file. */
export const partPath = (final: string): string => join(final.slice(0, final.length - basename(final).length), `.${basename(final)}.part`);

/** The path for `name` in `dir`, numbered like a browser's when the name is taken or still being written. */
export function freePath(dir: string, name: string, exists: (path: string) => boolean): string {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 0; ; n++) {
    const path = join(dir, n === 0 ? name : `${stem} (${n})${ext}`);
    if (!exists(path) && !exists(partPath(path))) return path;
  }
}
