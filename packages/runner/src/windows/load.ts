import type * as Windows from './index.js';

export type WindowsSupport = typeof Windows;

let loaded: WindowsSupport | null = null;

/**
 * The only way into the Windows code (plan 42). It is imported on Windows and nowhere else, once, when the runner
 * starts; after that `win()` answers without waiting, so each place that differs needs one line.
 */
export async function initWindows(platform: NodeJS.Platform = process.platform): Promise<WindowsSupport | null> {
  if (platform !== 'win32') return null;
  loaded ??= await import('./index.js');
  return loaded;
}

export const win = (): WindowsSupport | null => loaded;
