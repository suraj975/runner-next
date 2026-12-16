// npm start and the login service on native Windows (plan 42).
import { execFileSync } from 'node:child_process';
import { dirname, win32 } from 'node:path';

/** npm is a .cmd on Windows, which Node starts only through a shell; its own script is run with node instead. */
export function npmBuild(root, env = process.env, run = execFileSync) {
  const npm = env.npm_execpath ?? win32.join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  run(process.execPath, [npm, 'run', 'build', '--silent'], { cwd: root, stdio: 'inherit' });
}

const TASK = 'Runner Next';

export const taskService = (_osHome, home) => ({ kind: 'schtasks', file: win32.join(home, 'service.cmd') });

export const TASK_ARGS = {
  create: file => ['/Create', '/TN', TASK, '/SC', 'ONLOGON', '/TR', `"${file}"`, '/RL', 'LIMITED', '/F'],
  run: ['/Run', '/TN', TASK],
  end: ['/End', '/TN', TASK],
  remove: ['/Delete', '/TN', TASK, '/F'],
  query: ['/Query', '/TN', TASK, '/FO', 'LIST'],
};

const q = s => `"${s}"`;

/** The task's script: npm start without a browser, output to the service log, started again 30 seconds after it stops. */
export function taskScript(o) {
  const args = [o.node, win32.join(o.root, 'scripts', 'start.mjs')].map(q).concat('--no-open',
    ...(o.controlPlaneConfig ? ['--config', q(o.controlPlaneConfig), '--runner-config', q(o.runnerConfig)] : []));
  return ['@echo off', `cd /d ${q(o.root)}`, ':start', `${args.join(' ')} >> ${q(win32.join(o.home, 'logs', 'service.log'))} 2>&1`,
    'timeout /t 30 /nobreak >nul', 'goto start', ''].join('\r\n');
}
