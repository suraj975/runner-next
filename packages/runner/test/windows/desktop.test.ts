import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { canRead } from '../../src/windows/browser-read.js';
import { createPolicy } from '../../src/policy.js';
import { windowsPolicy } from '../../src/windows/policy.js';
import { findCodex, checkSdk } from '../../src/windows/tools.js';
import { dependencyFilesHash } from '../../src/verify.js';
import { sh, tempRepo } from '../gitutil.js';

describe.runIf(process.platform === 'win32')('Windows desktop and .NET', () => {
  it('reruns restore when the project, central package versions or NuGet configuration changes', async () => {
    const repo = tempRepo();
    const hash = () => dependencyFilesHash(repo, 'HEAD', ['dotnet restore']);
    let previous = await hash();
    for (const file of ['src/Api.csproj', 'Directory.Packages.props', 'NuGet.Config', 'packages.lock.json', 'global.json', 'Orders.slnx', 'src/Orders.cs']) {
      writeFileSync(join(repo, file), 'fixture');
      sh(repo, 'add', file);
      sh(repo, 'commit', '-qm', 'fixture');
      const current = await hash();
      expect(current === previous, file).toBe(file.endsWith('.cs'));
      previous = current;
    }
  });
  it('resolves the npm package behind a shim, including a path with spaces', () => {
    const root = 'C:\\A B\\npm';
    const exe = join(root, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
    expect(findCodex({ Path: root }, p => p === exe || p === join(root, 'codex.cmd'), 'x64')).toBe(exe);
    expect(findCodex({}, () => false)).toBe('codex.exe');
  });
  it('names an unavailable SDK pin before setup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'missing sdk '));
    writeFileSync(join(dir, 'global.json'), '{"sdk":{"version":"99.0.100","rollForward":"disable"}}');
    expect(await checkSdk(dir)).toMatchObject({ ok: false, check: 'dotnet_sdk', output: expect.stringContaining('99.0.100') });
  });
  it('limits Read to real files in this session, including across junctions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'screenshot test '));
    const shots = join(dir, 'shots');
    mkdirSync(shots);
    writeFileSync(join(shots, 'image.png'), 'image');
    writeFileSync(join(dir, 'outside'), 'private');
    symlinkSync(dir, join(shots, 'link'), 'junction');
    expect(canRead([shots], join(shots, 'image.png'))).toBe(true);
    expect(canRead([shots], join(dir, 'outside'))).toBe(false);
    expect(canRead([shots], join(shots, 'link', 'outside'))).toBe(false);
  });
  it('allows .NET inspection without granting a build in a read phase', () => {
    const cfg = { worktree: 'C:\\data\\jobs\\test\\worktree', forbiddenPaths: [], access: 'read' as const };
    const policy = windowsPolicy(createPolicy(cfg), cfg);
    const can = (command: string) => policy({ name: 'mcp__runner__shell', input: { command } }).allow;
    for (const c of ['--info', '--version', '--list-sdks', 'list package', 'list reference']) expect(can('dotnet ' + c)).toBe(true);
    for (const c of ['build', 'restore', 'test', 'run', '--info; dotnet build']) expect(can('dotnet ' + c)).toBe(false);
  });
});
