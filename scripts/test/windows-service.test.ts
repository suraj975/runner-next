import { describe, it, expect } from 'vitest';
import { npmBuild, TASK_ARGS, taskScript, taskService } from '../lib/windows/index.mjs';

const o = { node: 'C:\\Program Files\\nodejs\\node.exe', root: 'C:\\src\\runner-next', home: 'C:\\Users\\user\\.runner-next', path: 'C:\\x' };

describe('npm start on Windows', () => {
  it('builds with npm run through node, since npm is a .cmd that Node will not start without a shell', () => {
    const calls: unknown[][] = [];
    npmBuild('C:\\src\\runner-next', { npm_execpath: 'C:\\npm\\bin\\npm-cli.js' }, (...a: unknown[]) => { calls.push(a); });
    expect(calls).toEqual([[process.execPath, ['C:\\npm\\bin\\npm-cli.js', 'run', 'build', '--silent'], { cwd: 'C:\\src\\runner-next', stdio: 'inherit' }]]);
  });
});

describe('the login service on Windows', () => {
  it('is a Task Scheduler task at logon that runs a script in the Runner Next home', () => {
    expect(taskService('C:\\Users\\user', 'C:\\Users\\user\\.runner-next')).toEqual({ kind: 'schtasks', file: 'C:\\Users\\user\\.runner-next\\service.cmd' });
    expect(TASK_ARGS.create('C:\\Users\\user\\.runner-next\\service.cmd'))
      .toEqual(['/Create', '/TN', 'Runner Next', '/SC', 'ONLOGON', '/TR', '"C:\\Users\\user\\.runner-next\\service.cmd"', '/RL', 'LIMITED', '/F']);
    expect(TASK_ARGS.remove).toEqual(['/Delete', '/TN', 'Runner Next', '/F']);
  });

  it('runs npm start without a browser, logs to the service log, and starts again after 30 seconds', () => {
    const script = taskScript({ ...o, controlPlaneConfig: 'C:\\c\\cp.json', runnerConfig: 'C:\\c\\r.json' });
    expect(script).toContain('cd /d "C:\\src\\runner-next"');
    expect(script).toContain('"C:\\Program Files\\nodejs\\node.exe" "C:\\src\\runner-next\\scripts\\start.mjs" --no-open --config "C:\\c\\cp.json" --runner-config "C:\\c\\r.json" >> "C:\\Users\\user\\.runner-next\\logs\\service.log" 2>&1');
    expect(script).toMatch(/timeout \/t 30 \/nobreak >nul\r\ngoto start/);
    expect(script).toContain('\r\n');
  });
});
