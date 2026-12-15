// What `npm run service` writes (plan 38), kept apart from launchctl and systemctl so it can be tested.
import { join } from 'node:path';

export const LABEL = 'dev.runner-next';

/** `npm start` options: `--no-open`, and `--config` with `--runner-config` for a machine set up the manual way. */
export function startArgs(argv) {
  const out = { open: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-open') out.open = false;
    else if (a === '--config' || a === '--runner-config') {
      const file = argv[++i];
      if (!file || file.startsWith('--')) throw new Error(`${a} needs a file`);
      out[a === '--config' ? 'controlPlaneConfig' : 'runnerConfig'] = file;
    } else throw new Error(`unknown option ${a}`);
  }
  if (!out.controlPlaneConfig !== !out.runnerConfig) throw new Error('give both --config and --runner-config, or neither');
  return out;
}

const command = ({ node, root, controlPlaneConfig, runnerConfig }) => [
  node, join(root, 'scripts/start.mjs'), '--no-open',
  ...(controlPlaneConfig ? ['--config', controlPlaneConfig, '--runner-config', runnerConfig] : []),
];

export const logFile = home => join(home, 'logs/service.log');

const xml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function launchAgentPlist(o) {
  const log = xml(logFile(o.home));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${command(o).map(a => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(o.root)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(o.path)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>${log}</string>
  <key>StandardErrorPath</key>
  <string>${log}</string>
</dict>
</plist>
`;
}

const quoted = s => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function systemdUnit(o) {
  return `[Unit]
Description=Runner Next
After=network-online.target

[Service]
ExecStart=${command(o).map(quoted).join(' ')}
WorkingDirectory=${o.root}
Environment=${quoted(`PATH=${o.path}`)}
Restart=on-failure
RestartSec=30
StandardOutput=append:${logFile(o.home)}
StandardError=append:${logFile(o.home)}

[Install]
WantedBy=default.target
`;
}

export function serviceFor(platform, osHome) {
  if (platform === 'darwin') return { kind: 'launchd', file: join(osHome, 'Library/LaunchAgents', `${LABEL}.plist`) };
  if (platform === 'linux') return { kind: 'systemd', file: join(osHome, '.config/systemd/user/runner-next.service') };
  throw new Error(`starting at login is not supported on ${platform === 'win32' ? 'Windows' : platform} yet; Windows needs the fixes in plan 24 first`);
}

/**
 * `launchctl bootout` returns before launchd has let the old service go, and a `bootstrap` in that window fails with
 * "Input/output error". Waits for the old one to be gone (up to 10 seconds), then starts the new one, trying 3 times.
 */
export function restartLaunchd({ launchctl, sleep, domain, file, write }) {
  const target = `${domain}/${LABEL}`;
  try { launchctl(['bootout', target]); } catch { /* not loaded */ }
  write();
  for (let i = 0; i < 40; i++) {
    try { launchctl(['print', target]); } catch { break; }
    sleep(250);
  }
  for (let tries = 1; ; tries++) {
    try { return launchctl(['bootstrap', domain, file]); } catch (e) {
      if (tries === 3) throw e;
      sleep(1000);
    }
  }
}
