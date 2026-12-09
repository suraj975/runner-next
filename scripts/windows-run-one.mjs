import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { WindowsMxcAdapter } from '@runner-next/providers';
import {
  BUNDLED_SKILLS_DIR, ControlPlaneClient, FileSecretStore, LocalCodeHost,
  codexHome, deniedReadPaths, driveJob, loadRunnerConfig, loadSkills,
} from '@runner-next/runner';

const [configPath, authDirectory] = process.argv.slice(2);
if (process.platform !== 'win32' || !configPath) {
  throw new Error('Usage on Windows: node scripts/windows-run-one.mjs <runner-config.json> [signed-in-codex-home]');
}
const cfg = loadRunnerConfig(configPath);
if (!cfg.providers.codex || cfg.providers.claude) throw new Error('Configure this pilot runner for Codex only.');
const home = authDirectory ? resolve(authDirectory) : codexHome(cfg);
const adapter = new WindowsMxcAdapter(home, [...deniedReadPaths(cfg.dataDir), resolve(configPath)]);
const available = await adapter.available();
if (!available.ok) throw new Error(available.reason);
const client = new ControlPlaneClient(cfg);
const skills = loadSkills([BUNDLED_SKILLS_DIR, ...(cfg.skillsDir ? [cfg.skillsDir] : [])]);
await client.hello({
  name: cfg.name, repoIds: cfg.repoIds, capabilities: [], toolchain: {node: process.version},
  dataDir: cfg.dataDir, skills: [...skills.values()], models: {codex: await adapter.models()},
  agents: {codex: {signedIn: true, detail: 'Native Windows MXC'}},
});
const claim = await client.claim(cfg.repoIds);
if (claim) {
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  try {
    await driveJob({
      cfg, client, adapters: {codex: adapter}, run: adapter.run, newId: randomUUID,
      host: () => new LocalCodeHost(), env: process.env, skills,
      secrets: new FileSecretStore(cfg.dataDir), log: console.log,
    }, claim, stop.signal);
  } catch (error) {
    await client.release(claim.job.id, claim.generation, 'released').catch(() => {});
    throw error;
  }
} else console.log('No matching job queued.');
