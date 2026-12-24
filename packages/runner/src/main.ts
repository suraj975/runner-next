#!/usr/bin/env node
import { realDesktopHost } from './desktop.js';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ClaudeAdapter, CodexAdapter, type ProviderAdapter } from '@runner-next/providers';
import { codexHome, loadRunnerConfig, type RunnerConfig } from './config.js';
import { desktopFile, readAppBrowser } from './app-browser.js';
import { ControlPlaneClient } from './client.js';
import { run } from './exec.js';
import { runLoop } from './loop.js';
import { initWindows, win } from './windows/load.js';
import { createCodeHost } from './code-hosts.js';
import { withSavedSecrets } from './secrets.js';
import { BUNDLED_SKILLS_DIR, loadSkills } from './skills.js';
import { createSecretStore } from './secrets.js';

/** Where the runner's own Codex login and sessions live; sign in once with `CODEX_HOME=<this> codex login`. */
export { codexHome };

export function createAdapters(cfg: RunnerConfig): Record<string, ProviderAdapter> {
  return {
    ...(cfg.providers.claude ? { claude: new ClaudeAdapter() } : {}),
    ...(cfg.providers.codex ? { codex: new CodexAdapter({ codexHome: codexHome(cfg), ownHome: process.env.CODEX_HOME ?? join(homedir(), '.codex'), ...win()?.codexOptions }) } : {}),
  };
}


async function cli(argv: string[]): Promise<void> {
  const i = argv.indexOf('--config');
  const configPath = i >= 0 ? argv[i + 1] : undefined;
  if (!configPath) throw new Error('usage: runner-next-runner --config <path>');
  const cfg = loadRunnerConfig(configPath);
  await initWindows();
  const ctrl = new AbortController();
  process.on('SIGINT', () => ctrl.abort());
  process.on('SIGTERM', () => ctrl.abort());
  const log = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);
  const skills = loadSkills([BUNDLED_SKILLS_DIR, ...(cfg.skillsDir ? [cfg.skillsDir] : [])]);
  log(`skills: ${[...skills.values()].map(s => `${s.name}${s.default ? '' : ' (opt-in)'} [${s.phases.join(',')}]`).join('; ')}`);
  log(`runner ${cfg.name} polling ${cfg.controlPlaneUrl} for repos ${cfg.repoIds.join(', ')}`);
  const secrets = createSecretStore({ platform: process.platform, dataDir: cfg.dataDir, runnerName: cfg.name });
  await runLoop({
    cfg, client: new ControlPlaneClient(cfg), adapters: createAdapters(cfg), run, newId: randomUUID,
    host: async profile => createCodeHost(profile, await withSavedSecrets(process.env, secrets)), env: process.env, secrets, skills, log,
    appBrowser: () => readAppBrowser(desktopFile(process.env, homedir())),
    desktop: realDesktopHost(process.env),
  }, ctrl.signal);
  log('runner stopped');
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  cli(process.argv.slice(2)).catch(err => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
