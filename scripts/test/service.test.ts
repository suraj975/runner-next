import { describe, it, expect } from 'vitest';
import { launchAgentPlist, restartLaunchd, serviceFor, startArgs, systemdUnit } from '../lib/service-files.mjs';

const base = {
  node: '/opt/node/bin/node',
  root: '/Users/user/runner-next',
  home: '/Users/user/.runner-next',
  path: '/opt/node/bin:/opt/homebrew/bin:/usr/bin:/bin',
};

describe('npm start arguments', () => {
  it('reads --no-open and the two config files', () => {
    expect(startArgs([])).toEqual({ open: true });
    expect(startArgs(['--no-open', '--config', 'cp.json', '--runner-config', 'r.json']))
      .toEqual({ open: false, controlPlaneConfig: 'cp.json', runnerConfig: 'r.json' });
  });

  it('refuses one config without the other, a flag without its file, and anything unknown', () => {
    expect(() => startArgs(['--config', 'cp.json'])).toThrow(/both --config and --runner-config/);
    expect(() => startArgs(['--config'])).toThrow(/--config needs a file/);
    expect(() => startArgs(['--open-later'])).toThrow(/unknown option --open-later/);
  });
});

describe.skipIf(process.platform === 'win32')('the login service', () => {
  it('on macOS runs npm start without opening a browser, with the PATH, restarting only after a failure', () => {
    const plist = launchAgentPlist(base);
    expect(plist).toContain('<string>dev.runner-next</string>');
    expect(plist).toContain([
      '<array>', '    <string>/opt/node/bin/node</string>', '    <string>/Users/user/runner-next/scripts/start.mjs</string>',
      '    <string>--no-open</string>', '  </array>',
    ].join('\n'));
    expect(plist).toContain('<key>WorkingDirectory</key>\n  <string>/Users/user/runner-next</string>');
    expect(plist).toContain('<key>PATH</key>\n    <string>/opt/node/bin:/opt/homebrew/bin:/usr/bin:/bin</string>');
    expect(plist).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(plist).toContain('<key>SuccessfulExit</key>\n    <false/>');
    expect(plist).toContain('<key>ThrottleInterval</key>\n  <integer>30</integer>');
    // Without it launchd runs the service below every app and terminal, and the board waits while the machine is busy.
    expect(plist).toContain('<key>ProcessType</key>\n  <string>Interactive</string>');
    expect(plist).toContain('<string>/Users/user/.runner-next/logs/service.log</string>');
  });

  it('passes config files through and escapes XML in paths', () => {
    const plist = launchAgentPlist({ ...base, root: '/Users/user/R&D <next>', controlPlaneConfig: '/c/cp.json', runnerConfig: '/c/r.json' });
    expect(plist).toContain('<string>/Users/user/R&amp;D &lt;next&gt;/scripts/start.mjs</string>');
    expect(plist).toContain('<string>--config</string>\n    <string>/c/cp.json</string>\n    <string>--runner-config</string>\n    <string>/c/r.json</string>');
  });

  it('on Linux is a systemd user unit with the same command and PATH', () => {
    const unit = systemdUnit({ ...base, root: '/home/user/runner next', controlPlaneConfig: '/c/cp.json', runnerConfig: '/c/r.json' });
    expect(unit).toContain('ExecStart="/opt/node/bin/node" "/home/user/runner next/scripts/start.mjs" "--no-open" "--config" "/c/cp.json" "--runner-config" "/c/r.json"');
    expect(unit).toContain('WorkingDirectory=/home/user/runner next');
    expect(unit).toContain('Environment="PATH=/opt/node/bin:/opt/homebrew/bin:/usr/bin:/bin"');
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('RestartSec=30');
    expect(unit).toContain('WantedBy=default.target');
  });

  it('knows where each platform keeps it, and refuses Windows until plan 24', () => {
    expect(serviceFor('darwin', '/Users/user')).toEqual({ kind: 'launchd', file: '/Users/user/Library/LaunchAgents/dev.runner-next.plist' });
    expect(serviceFor('linux', '/home/user')).toEqual({ kind: 'systemd', file: '/home/user/.config/systemd/user/runner-next.service' });
    expect(() => serviceFor('win32', 'C:\\Users\\ada')).toThrow(/Windows.*plan 24/);
  });
});

describe('reinstalling on macOS', () => {
  const fake = (goneAfter: number, bootstrapFails = 0) => {
    const calls: string[] = [];
    let prints = 0;
    let fails = bootstrapFails;
    const launchctl = (argv: string[]) => {
      calls.push(argv[0]!);
      if (argv[0] === 'print' && ++prints <= goneAfter) return 'state = running';
      if (argv[0] === 'print') throw new Error('not found');
      if (argv[0] === 'bootstrap' && fails-- > 0) throw new Error('Bootstrap failed: 5: Input/output error');
      return '';
    };
    return { calls, launchctl, sleep: () => {} };
  };

  it('starts the new service only once the old one is gone', () => {
    const f = fake(3);
    restartLaunchd({ ...f, domain: 'gui/501', file: '/x.plist', write: () => f.calls.push('write') });
    expect(f.calls).toEqual(['bootout', 'write', 'print', 'print', 'print', 'print', 'bootstrap']);
  });

  it('tries the start again while launchd is still letting go, then gives up with its error', () => {
    const f = fake(0, 2);
    restartLaunchd({ ...f, domain: 'gui/501', file: '/x.plist', write: () => {} });
    expect(f.calls.filter(c => c === 'bootstrap')).toHaveLength(3);
    const stuck = fake(0, 99);
    expect(() => restartLaunchd({ ...stuck, domain: 'gui/501', file: '/x.plist', write: () => {} })).toThrow(/Input\/output error/);
  });
});
