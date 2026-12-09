// The only way into the scripts' Windows code (plan 42): imported on Windows and nowhere else.
export const win = process.platform === 'win32' ? await import('./index.mjs') : null;
