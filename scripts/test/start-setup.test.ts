import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureSetup, homeFor, nodeTooOld, subjectName } from '../start-setup.mjs';

const fresh = () => mkdtempSync(join(tmpdir(), 'rn-home-'));

describe('npm start setup', () => {
  it('lives in ~/.runner-next unless RUNNER_NEXT_HOME says otherwise', () => {
    expect(homeFor({}, '/Users/me')).toBe(join('/Users/me', '.runner-next'));
    expect(homeFor({ RUNNER_NEXT_HOME: '/tmp/rn' }, '/Users/me')).toBe('/tmp/rn');
  });

  it('turns a host or user name into a subject', () => {
    expect(subjectName('Ada.Lovelace')).toBe('ada-lovelace');
    expect(subjectName('LAPTOP-AdaL.local')).toBe('laptop-adal-local');
  });

  it('needs Node 22 or newer', () => {
    expect(nodeTooOld('v20.11.0')).toBe(true);
    expect(nodeTooOld('v22.0.0')).toBe(false);
  });

  it('a first start writes both configs, readable only by the user, with a runner token made once', () => {
    const home = fresh();
    const made: string[] = [];
    const r = ensureSetup({ home, hostname: 'Laptop.local', createRunnerToken: (cp, subject) => { made.push(`${cp} ${subject}`); return 'rn_r_x'; } });
    expect(made).toEqual([`${join(home, 'control-plane.json')} laptop-local`]);
    expect(JSON.parse(readFileSync(r.controlPlaneConfig, 'utf8'))).toEqual({ dataDir: join(home, 'data') });
    expect(JSON.parse(readFileSync(r.runnerConfig, 'utf8'))).toEqual({
      controlPlaneUrl: 'http://127.0.0.1:4100', token: 'rn_r_x', name: 'laptop-local', dataDir: join(home, 'runner'), repoIds: [],
    });
    if (process.platform !== 'win32') expect(statSync(r.runnerConfig).mode & 0o777).toBe(0o600);
    if (process.platform !== 'win32') expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(r.created).toEqual(['control-plane.json', 'runner.json']);
  });

  it('a later start changes nothing and makes no token', () => {
    const home = fresh();
    ensureSetup({ home, hostname: 'laptop', createRunnerToken: () => 'rn_r_x' });
    writeFileSync(join(home, 'runner.json'), JSON.stringify({ edited: true }));
    const r = ensureSetup({ home, hostname: 'laptop', createRunnerToken: () => { throw new Error('made a second token'); } });
    expect(r.created).toEqual([]);
    expect(JSON.parse(readFileSync(r.runnerConfig, 'utf8'))).toEqual({ edited: true });
  });
});
