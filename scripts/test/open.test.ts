import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openConfig, signInLink, writeRunning } from '../lib/sign-in.mjs';

const fresh = () => mkdtempSync(join(tmpdir(), 'rn-open-'));

describe('npm run open', () => {
  it('uses --config when given', () => {
    expect(openConfig({ argv: ['--config', '/etc/rn/cp.json'], home: fresh() })).toBe('/etc/rn/cp.json');
  });

  it('otherwise the config the running Runner Next wrote at start, so it finds a service installed with --config', () => {
    const home = fresh();
    writeRunning(home, '/srv/rn/control-plane.json');
    expect(JSON.parse(readFileSync(join(home, 'running.json'), 'utf8'))).toEqual({ controlPlaneConfig: '/srv/rn/control-plane.json' });
    expect(openConfig({ argv: [], home })).toBe('/srv/rn/control-plane.json');
  });

  it('otherwise the default control-plane.json in the home folder', () => {
    const home = fresh();
    expect(openConfig({ argv: [], home })).toBe(join(home, 'control-plane.json'));
    writeFileSync(join(home, 'running.json'), 'not json');
    expect(openConfig({ argv: [], home })).toBe(join(home, 'control-plane.json'));
  });

  it('refuses an unknown option or a --config without a file', () => {
    expect(() => openConfig({ argv: ['--nope'], home: fresh() })).toThrow('unknown option --nope');
    expect(() => openConfig({ argv: ['--config'], home: fresh() })).toThrow('--config needs a file');
  });

  it('--print is taken beside --config: the link is printed for the desktop app instead of opened (plan 53)', () => {
    const home = fresh();
    expect(openConfig({ argv: ['--print'], home })).toBe(join(home, 'control-plane.json'));
    expect(openConfig({ argv: ['--print', '--config', '/etc/rn/cp.json'], home })).toBe('/etc/rn/cp.json');
  });

  it('npm start also records the Node it runs with, which the desktop app starts Runner Next with (plan 53)', () => {
    const home = fresh();
    writeRunning(home, '/srv/rn/control-plane.json', '/n/bin/node');
    expect(JSON.parse(readFileSync(join(home, 'running.json'), 'utf8'))).toEqual({ controlPlaneConfig: '/srv/rn/control-plane.json', node: '/n/bin/node' });
  });

  it('the link carries the one-time code to the sign-in page', () => {
    expect(signInLink('http://127.0.0.1:5173', 'rn_c_a+b')).toBe('http://127.0.0.1:5173/#/sign-in?code=rn_c_a%2Bb');
  });
});
