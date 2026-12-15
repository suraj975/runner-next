import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const RUNNING = 'running.json';

/**
 * `npm start` records the control plane config it runs with, so `npm run open` finds it (plan 41), and the Node it
 * runs with, which the desktop app starts Runner Next with again (plan 53).
 */
export function writeRunning(home, controlPlaneConfig, node) {
  writeFileSync(join(home, RUNNING), JSON.stringify({ controlPlaneConfig, ...(node ? { node } : {}) }, null, 2) + '\n', { mode: 0o600 });
}

/** The control plane config `npm run open` makes its code with: --config, else the running one, else the default. */
export function openConfig({ argv, home }) {
  let given = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--print') continue;
    if (argv[i] !== '--config') throw new Error(`unknown option ${argv[i]}`);
    given = argv[++i];
    if (!given || given.startsWith('--')) throw new Error('--config needs a file');
  }
  if (given) return given;
  const running = join(home, RUNNING);
  if (existsSync(running)) {
    try {
      const { controlPlaneConfig } = JSON.parse(readFileSync(running, 'utf8'));
      if (typeof controlPlaneConfig === 'string' && controlPlaneConfig) return controlPlaneConfig;
    } catch { /* a damaged file: fall back to the default */ }
  }
  return join(home, 'control-plane.json');
}

export const signInLink = (webUrl, code) => `${webUrl}/#/sign-in?code=${encodeURIComponent(code)}`;
