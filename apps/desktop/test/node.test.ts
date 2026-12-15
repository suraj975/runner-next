import { describe, it, expect } from 'vitest';
import { findNode22, pathFromShell, SHELL_PATH_COMMAND, type NodeProbe } from '../src/node.js';

const probe = (over: Partial<NodeProbe> & { versions: Record<string, string> }): NodeProbe => ({
  platform: 'darwin', env: {}, home: '/Users/me', preferred: null,
  list: () => [], version: file => over.versions[file] ?? null, ...over,
});

describe('finding Node 22 for Runner Next (plan 53)', () => {
  it('finds quoted Windows paths, Volta and fnm without selecting an incompatible native build', () => {
    const windows = { platform: 'win32' as const, home: 'C:\\Users\\A B' };
    const node = 'D:\\Node 22\\node.exe';
    const versions = { [node]: 'v22.8.0' };
    expect(findNode22(probe({ ...windows, env: { Path: '"D:\\Node 22"' }, versions }))).toBe(node);
    expect(findNode22(probe({ ...windows, preferred: node, versions, loads: () => false }))).toBeNull();
    for (const [name, file] of [['VOLTA_HOME', 'D:\\tools\\bin\\node.exe'], ['FNM_DIR', 'D:\\tools\\node-versions\\v22.8.0\\installation\\node.exe']] as const) {
      expect(findNode22(probe({ ...windows, env: { [name]: 'D:\\tools' }, list: () => ['v22.8.0'], versions: { [file]: 'v22.8.0' } }))).toBe(file);
    }
  });
  it('takes the Node that last ran Runner Next when it still works', () => {
    expect(findNode22(probe({ preferred: '/opt/n/bin/node', env: { PATH: '/usr/local/bin' }, versions: { '/opt/n/bin/node': 'v22.4.0', '/usr/local/bin/node': 'v22.9.0' } }))).toBe('/opt/n/bin/node');
  });

  it('then the first Node on the PATH that is 22 or newer', () => {
    expect(findNode22(probe({ env: { PATH: '/old/bin:/usr/local/bin' }, versions: { '/old/bin/node': 'v20.11.0', '/usr/local/bin/node': 'v22.9.0' } }))).toBe('/usr/local/bin/node');
  });

  it('then nvm, the newest 22 before anything newer: an app opened from the Dock has no shell PATH', () => {
    const p = probe({
      env: { PATH: '/usr/bin:/bin' }, list: dir => dir === '/Users/me/.nvm/versions/node' ? ['v20.1.0', 'v22.1.0', 'v22.23.2', 'v24.2.0'] : [],
      versions: { '/Users/me/.nvm/versions/node/v22.1.0/bin/node': 'v22.1.0', '/Users/me/.nvm/versions/node/v22.23.2/bin/node': 'v22.23.2', '/Users/me/.nvm/versions/node/v24.2.0/bin/node': 'v24.2.0' },
    });
    expect(findNode22(p)).toBe('/Users/me/.nvm/versions/node/v22.23.2/bin/node');
    expect(findNode22({ ...p, env: { PATH: '/usr/bin', NVM_DIR: '/data/nvm' }, list: dir => dir === '/data/nvm/versions/node' ? ['v24.2.0'] : [], version: f => f === '/data/nvm/versions/node/v24.2.0/bin/node' ? 'v24.2.0' : null }))
      .toBe('/data/nvm/versions/node/v24.2.0/bin/node');
  });

  it('then the usual install folders', () => {
    expect(findNode22(probe({ env: {}, versions: { '/opt/homebrew/bin/node': 'v22.0.0' } }))).toBe('/opt/homebrew/bin/node');
    expect(findNode22(probe({ platform: 'linux', home: '/home/me', env: {}, versions: { '/usr/bin/node': 'v23.1.0' } }))).toBe('/usr/bin/node');
  });

  it('on Windows: node.exe on the PATH, nvm for Windows, then Program Files', () => {
    const win = { platform: 'win32' as const, home: 'C:\\Users\\me' };
    expect(findNode22(probe({ ...win, env: { Path: 'C:\\tools;C:\\Program Files\\nodejs' }, versions: { 'C:\\Program Files\\nodejs\\node.exe': 'v22.3.0' } }))).toBe('C:\\Program Files\\nodejs\\node.exe');
    expect(findNode22(probe({ ...win, env: { NVM_HOME: 'C:\\nvm' }, list: dir => dir === 'C:\\nvm' ? ['v18.0.0', 'v22.5.1'] : [], versions: { 'C:\\nvm\\v22.5.1\\node.exe': 'v22.5.1' } }))).toBe('C:\\nvm\\v22.5.1\\node.exe');
    expect(findNode22(probe({ ...win, env: { ProgramFiles: 'D:\\Apps' }, versions: { 'D:\\Apps\\nodejs\\node.exe': 'v22.3.0' } }))).toBe('D:\\Apps\\nodejs\\node.exe');
  });

  it('prefers the Node that loads Runner Next\'s native modules: they are built for one Node, and a newer one on the PATH cannot load them', () => {
    const versions = { '/opt/homebrew/bin/node': 'v25.2.0', '/Users/me/.nvm/versions/node/v22.23.2/bin/node': 'v22.23.2' };
    const p = probe({ env: { PATH: '/opt/homebrew/bin' }, list: dir => dir === '/Users/me/.nvm/versions/node' ? ['v22.23.2'] : [], versions });
    expect(findNode22(p)).toBe('/opt/homebrew/bin/node');
    expect(findNode22({ ...p, loads: file => file.includes('v22.23.2') })).toBe('/Users/me/.nvm/versions/node/v22.23.2/bin/node');
    // Before the first install nothing loads them yet; the first Node that is new enough builds them.
    expect(findNode22({ ...p, loads: () => false })).toBe('/opt/homebrew/bin/node');
  });

  it('says there is none when every Node is too old or missing', () => {
    expect(findNode22(probe({ env: { PATH: '/usr/local/bin' }, versions: { '/usr/local/bin/node': 'v20.19.0' } }))).toBeNull();
    expect(findNode22(probe({ versions: {} }))).toBeNull();
  });

  it('reads the login shell\'s PATH from between its markers, whatever the shell prints around it', () => {
    expect(pathFromShell('Welcome back\n__RN_PATH__/Users/me/.nvm/versions/node/v22.23.2/bin:/opt/homebrew/bin:/usr/bin\n__RN_PATH__\n')).toBe('/Users/me/.nvm/versions/node/v22.23.2/bin:/opt/homebrew/bin:/usr/bin');
    // printenv gives the PATH joined with colons in every shell; fish would join "$PATH" with spaces.
    expect(SHELL_PATH_COMMAND).toBe('printf __RN_PATH__; printenv PATH; printf __RN_PATH__');
    expect(pathFromShell('__RN_PATH__\n__RN_PATH__')).toBeNull();
    expect(pathFromShell('no markers here')).toBeNull();
    expect(pathFromShell('__RN_PATH____RN_PATH__')).toBeNull();
  });
});
