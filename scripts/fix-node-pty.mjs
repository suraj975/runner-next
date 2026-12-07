// node-pty 1.1.0's prebuilt spawn-helper is published without the execute bit, so every spawn fails with
// "posix_spawnp failed"; restore it after install.
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dirname, '..', 'node_modules', 'node-pty', 'prebuilds');
if (existsSync(dir)) {
  for (const platform of readdirSync(dir)) {
    const helper = join(dir, platform, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
}
