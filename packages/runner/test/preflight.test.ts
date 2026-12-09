import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { RepoProfileSchema } from '@runner-next/core';
import { FakeAdapter } from '@runner-next/providers';
import { runPreflight } from '../src/preflight.js';
import type { ExecResult } from '../src/exec.js';
import type { RunnerConfig } from '../src/config.js';
import { driveJob, runLoop, type RunnerDeps } from '../src/loop.js';
import type { Claim } from '../src/client.js';
import { sh, tempDir } from './gitutil.js';

const ok = (stdout = ''): ExecResult => ({ exitCode: 0, stdout, stderr: '', durationMs: 1, timedOut: false });
const fail = (stderr = 'nope'): ExecResult => ({ exitCode: 1, stdout: '', stderr, durationMs: 1, timedOut: false });

const profile = RepoProfileSchema.parse({
  path: tempDir("rn-test repo's path-"),
  preflight: [
    { name: 'node', command: 'node --version', expect: '^v22\\.' },
    { name: 'dotnet', command: 'dotnet --list-sdks', expect: '8\\.0' },
  ],
  verify: [{ name: 'test', command: 'npm test' }],
});
const cfg = { allowApiKey: false } as RunnerConfig;

function fakeRun(overrides: Record<string, ExecResult> = {}) {
  return vi.fn(async (command: string) => {
    for (const [k, v] of Object.entries(overrides)) if (command.includes(k)) return v;
    if (command.includes('node --version')) return ok('v22.23.2\n');
    if (command.includes('dotnet --list-sdks')) return ok('8.0.404 [/usr/local/share/dotnet/sdk]\n9.0.100 [/x]\n');
    return ok('.git\n');
  });
}

const deps = (run = fakeRun(), over: Partial<{ env: Record<string, string | undefined>; platform: NodeJS.Platform }> = {}) =>
  ({ run, env: {}, platform: 'darwin' as NodeJS.Platform, providers: [new FakeAdapter(() => [])], ...over });

describe('runPreflight', () => {
  beforeAll(() => { sh(profile.path, 'init', '-q'); });
  afterAll(() => { rmSync(profile.path, { recursive: true, force: true }); });

  it.runIf(process.platform === 'win32')('refuses polling and previously claimed work before contacting the control plane', async () => {
    const client = { hello: vi.fn(), inbox: vi.fn() };
    const runner = { adapters: { codex: new FakeAdapter(() => [], { name: 'codex' }) }, client } as unknown as RunnerDeps;
    const resumed = { job: { id: 'existing-job', status: 'running' } } as unknown as Claim;
    await expect(runLoop(runner, AbortSignal.abort())).rejects.toMatchObject({ code: 'sandbox_available' });
    await expect(driveJob(runner, resumed)).rejects.toMatchObject({ code: 'sandbox_available' });
    expect(client.hello).not.toHaveBeenCalled();
    expect(client.inbox).not.toHaveBeenCalled();
  });

  it('passes and returns the toolchain map', async () => {
    expect(await runPreflight(deps(), profile, cfg)).toEqual({ ok: true, toolchain: { node: 'v22.23.2', dotnet: '8.0.404 [/usr/local/share/dotnet/sdk]' } });
  });

  it('fails repo_path for a directory that is not a git repo', async () => {
    const r = await runPreflight(deps(), { ...profile, path: process.execPath }, cfg);
    expect(r).toMatchObject({ ok: false, check: 'repo_path' });
    expect((r as { output: string }).output).toContain(process.execPath);
  });

  it('fails sandbox_available on linux without bwrap', async () => {
    const r = await runPreflight(deps(fakeRun({ bwrap: fail('') }), { platform: 'linux' }), profile, cfg);
    expect(r).toMatchObject({ ok: false, check: 'sandbox_available' });
  });

  it.each(['claude', 'codex'] as const)('refuses native Windows before running a command or signing in to %s', async name => {
    const run = fakeRun();
    const provider = new FakeAdapter(() => [], { name });
    const available = vi.spyOn(provider, 'available');
    const result = await runPreflight({ ...deps(run, { platform: 'win32' }), providers: [provider] }, profile, cfg);
    expect(result).toMatchObject({ ok: false, check: 'sandbox_available', output: expect.stringContaining(name) });
    expect(run).not.toHaveBeenCalled();
    expect(available).not.toHaveBeenCalled();
  });

  it('fails api_key_shadow when ANTHROPIC_API_KEY is set and allowApiKey is false', async () => {
    const r = await runPreflight(deps(fakeRun(), { env: { ANTHROPIC_API_KEY: 'sk-ant-x' } }), profile, cfg);
    expect(r).toMatchObject({ ok: false, check: 'api_key_shadow' });
    expect(JSON.stringify(r)).not.toContain('sk-ant-x');
    expect(await runPreflight(deps(fakeRun(), { env: { ANTHROPIC_API_KEY: 'k' } }), profile, { allowApiKey: true } as RunnerConfig)).toMatchObject({ ok: true });
  });

  it('fails a provider that is not available', async () => {
    const adapter = new FakeAdapter(() => []);
    adapter.available = async () => ({ ok: false, reason: 'not logged in' });
    const r = await runPreflight({ ...deps(), providers: [adapter] }, profile, cfg);
    expect(r).toEqual({ ok: false, check: 'provider:claude', output: 'not logged in' });
  });

  it('fails a profile check whose stdout does not match expect, returning its output', async () => {
    const r = await runPreflight(deps(fakeRun({ 'dotnet --list-sdks': ok('6.0.100 [/x]\n') })), profile, cfg);
    expect(r).toMatchObject({ ok: false, check: 'dotnet' });
    expect((r as { output: string }).output).toContain('6.0.100');
  });

  it('fails skills when the job names a skill that is not installed', async () => {
    const all = new Map([['tdd', { name: 'tdd', description: 'd', phases: ['implementation'], default: true, content: 'c', path: 'p' }]]) as never;
    const r = await runPreflight({ ...deps(), skills: { all, requested: ['tdd', '-tdd', 'frontend-qualty'] } }, profile, cfg);
    expect(r).toEqual({ ok: false, check: 'skills', output: expect.stringContaining('frontend-qualty') });
    expect(await runPreflight({ ...deps(), skills: { all, requested: ['-tdd'] } }, profile, cfg)).toMatchObject({ ok: true });
  });

  it('fails skill_template when the template is unknown or names a skill that does not exist', async () => {
    const all = new Map([['tdd', { name: 'tdd', description: 'd', phases: ['implementation'], default: true, content: 'c', path: 'p' }]]) as never;
    const unknown = await runPreflight({ ...deps(), skills: { all, requested: [], template: { asked: 'ghost', resolved: null } } }, profile, cfg);
    expect(unknown).toEqual({ ok: false, check: 'skill_template', output: expect.stringContaining('ghost') });
    const missing = await runPreflight({ ...deps(), skills: { all, requested: [], template: { asked: 'team', resolved: { name: 'team', skills: ['tdd', 'api-contracts'] } } } }, profile, cfg);
    expect(missing).toEqual({ ok: false, check: 'skill_template', output: expect.stringMatching(/team.*api-contracts/) });
    expect((missing as { output: string }).output).not.toContain('tdd,');
    expect(await runPreflight({ ...deps(), skills: { all, requested: [], template: { asked: 'team', resolved: { name: 'team', skills: ['tdd'] } } } }, profile, cfg)).toMatchObject({ ok: true });
  });

  it('fails code_host when the code host cannot be verified, naming the reason', async () => {
    const { CodeHostError } = await import('../src/code-hosts.js');
    const host = { type: 'github', verify: async () => { throw new CodeHostError('no_access', 'the token needs write access to github.com/acme/api'); }, push: async () => {}, openPullRequest: async () => ({ url: '' }) };
    const r = await runPreflight({ ...deps(), codeHost: async () => host }, profile, cfg);
    expect(r).toEqual({ ok: false, check: 'code_host', output: 'no_access: the token needs write access to github.com/acme/api' });
    const okHost = { ...host, verify: async () => {} };
    expect(await runPreflight({ ...deps(), codeHost: async () => okHost }, profile, cfg)).toMatchObject({ ok: true });
  });

  it('stops at the first failing check', async () => {
    const run = fakeRun({ 'node --version': fail('command not found') });
    const r = await runPreflight(deps(run), profile, cfg);
    expect(r).toMatchObject({ ok: false, check: 'node' });
    expect(run.mock.calls.some(c => String(c[0]).includes('dotnet'))).toBe(false);
  });
});
