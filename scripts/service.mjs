// `npm run service -- install | uninstall | status` (plan 38): starts Runner Next at login, without a terminal.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeFor } from './start-setup.mjs';
import { LABEL, launchAgentPlist, logFile, restartLaunchd, serviceFor, startArgs, systemdUnit } from './lib/service-files.mjs';
import { win } from './lib/windows/load.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const say = line => process.stdout.write(`[service] ${line}\n`);
const fail = line => { process.stderr.write(`[service] ${line}\n`); process.exit(1); };

const [action, ...rest] = process.argv.slice(2);
if (!['install', 'uninstall', 'status'].includes(action)) fail('usage: npm run service -- install [--config <file> --runner-config <file>] | uninstall | status');

let service, args;
try {
  service = win?.taskService(homedir(), homeFor(process.env, homedir())) ?? serviceFor(process.platform, homedir());
  args = startArgs(rest);
} catch (e) { fail(e.message); }

const home = homeFor(process.env, homedir());
const domain = `gui/${userInfo().uid}`;
const run = (cmd, argv, quiet = false) => execFileSync(cmd, argv, { encoding: 'utf8', stdio: quiet ? 'pipe' : ['ignore', 'pipe', 'inherit'] });
const attempt = (cmd, argv) => { try { return run(cmd, argv, true); } catch { return null; } };

if (action === 'install') {
  const options = {
    node: process.execPath, root, home, path: process.env.PATH ?? '',
    ...(args.controlPlaneConfig ? { controlPlaneConfig: resolve(args.controlPlaneConfig), runnerConfig: resolve(args.runnerConfig) } : {}),
  };
  for (const f of [options.controlPlaneConfig, options.runnerConfig]) if (f && !existsSync(f)) fail(`${f} does not exist`);
  mkdirSync(dirname(logFile(home)), { recursive: true });
  mkdirSync(dirname(service.file), { recursive: true });
  if (service.kind === 'schtasks') { writeFileSync(service.file, win.taskScript(options)); run('schtasks', win.TASK_ARGS.create(service.file)); run('schtasks', win.TASK_ARGS.run); }
  else if (service.kind === 'launchd') {
    restartLaunchd({
      launchctl: argv => run('launchctl', argv, true), sleep: ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
      domain, file: service.file, write: () => writeFileSync(service.file, launchAgentPlist(options)),
    });
  } else {
    writeFileSync(service.file, systemdUnit(options));
    run('systemctl', ['--user', 'daemon-reload']);
    run('systemctl', ['--user', 'enable', '--now', 'runner-next.service']);
  }
  say(`installed: Runner Next starts now and at every login. Its output goes to ${logFile(home)}.`);
  say('if Runner Next is already running in a terminal, stop it there; the service retries every 30 seconds until the ports are free.');
} else if (action === 'uninstall') {
  if (service.kind === 'schtasks') { attempt('schtasks', win.TASK_ARGS.end); attempt('schtasks', win.TASK_ARGS.remove); }
  else if (service.kind === 'launchd') attempt('launchctl', ['bootout', `${domain}/${LABEL}`]);
  else attempt('systemctl', ['--user', 'disable', '--now', 'runner-next.service']);
  if (existsSync(service.file)) unlinkSync(service.file);
  if (service.kind === 'systemd') attempt('systemctl', ['--user', 'daemon-reload']);
  say('removed: Runner Next no longer starts at login, and the running one was stopped.');
} else {
  if (!existsSync(service.file)) { say('not installed.'); process.exit(0); }
  if (service.kind === 'schtasks') say(`installed, ${/^Status:\s*(.+)$/m.exec(attempt('schtasks', win.TASK_ARGS.query) ?? '')?.[1]?.trim() ?? 'not found by Task Scheduler'}.`);
  else if (service.kind === 'launchd') {
    const info = attempt('launchctl', ['print', `${domain}/${LABEL}`]);
    const state = info && /^\s*state = (.+)$/m.exec(info)?.[1];
    const pid = info && /^\s*pid = (\d+)$/m.exec(info)?.[1];
    say(!info ? 'installed but not loaded; run install again.' : `installed, ${state ?? 'unknown state'}${pid ? ` (pid ${pid})` : ''}.`);
  } else {
    say(`installed, ${attempt('systemctl', ['--user', 'is-active', 'runner-next.service'])?.trim() ?? 'not active'}.`);
  }
  say(`output: ${logFile(home)}`);
}
