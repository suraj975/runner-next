// The first-start setup for `npm start` (plan 32), kept apart from the process handling so it can be tested.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const CONTROL_PLANE_URL = 'http://127.0.0.1:4100';
export const WEB_PORT = 5173;

export const homeFor = (env, osHome) => env.RUNNER_NEXT_HOME || join(osHome, '.runner-next');

export const subjectName = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'me';

export const nodeTooOld = version => Number(/^v(\d+)/.exec(version)?.[1] ?? 0) < 22;

const writePrivate = (path, value) => {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  chmodSync(path, 0o600);
};

/**
 * Writes what a first start needs into `home` and leaves anything already there alone. The runner token is made
 * once, by `createRunnerToken(controlPlaneConfigPath, subject)`; the user token is never stored.
 */
export function ensureSetup({ home, hostname, createRunnerToken }) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  const controlPlaneConfig = join(home, 'control-plane.json');
  const runnerConfig = join(home, 'runner.json');
  const created = [];
  if (!existsSync(controlPlaneConfig)) {
    writePrivate(controlPlaneConfig, { dataDir: join(home, 'data') });
    created.push('control-plane.json');
  }
  if (!existsSync(runnerConfig)) {
    const name = subjectName(hostname);
    const token = createRunnerToken(controlPlaneConfig, name);
    writePrivate(runnerConfig, { controlPlaneUrl: CONTROL_PLANE_URL, token, name, dataDir: join(home, 'runner'), repoIds: [] });
    created.push('runner.json');
  }
  return { controlPlaneConfig, runnerConfig, created };
}
