import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getPhase, getTemplate } from '@runner-next/core';
import { installCommand, runInstall } from '../src/install-packages.js';
import { buildPhaseTools } from '../src/phase-tools.js';
import { buildSystemPrompt, type PhaseContext } from '../src/prompts.js';
import { tempDir } from './gitutil.js';
import type { JobState } from '@runner-next/core';

const worktree = (files: Record<string, string> = { 'package.json': '{}' }) => {
  const dir = tempDir('rn-wt-');
  for (const [f, c] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), c); }
  return dir;
};

describe('the install command', () => {
  it('uses the package manager whose lockfile the repository has', () => {
    const npm = worktree();
    expect(installCommand(npm, { packages: ['@scope/kit@2.3.0', 'date-fns@^3'] })).toEqual({ cwd: npm, command: "npm install '@scope/kit@2.3.0' 'date-fns@^3'" });
    expect(installCommand(npm, { packages: ['vitest'], dev: true })).toEqual({ cwd: npm, command: "npm install --save-dev 'vitest'" });
    const pnpm = worktree({ 'package.json': '{}', 'pnpm-lock.yaml': '' });
    expect(installCommand(pnpm, { packages: ['kit'], dev: true })).toEqual({ cwd: pnpm, command: "pnpm add -D 'kit'" });
    const yarn = worktree({ 'package.json': '{}', 'yarn.lock': '' });
    expect(installCommand(yarn, { packages: ['kit@1'] })).toEqual({ cwd: yarn, command: "yarn add 'kit@1'" });
  });

  it('installs into a folder of a monorepo', () => {
    const dir = worktree({ 'package.json': '{}', 'package-lock.json': '{}', 'apps/admin/package.json': '{}' });
    expect(installCommand(dir, { packages: ['kit'], folder: 'apps/admin' })).toEqual({ cwd: join(dir, 'apps/admin'), command: "npm install 'kit'" });
  });

  it('refuses what is not a package name with an optional version', () => {
    const dir = worktree();
    for (const bad of ['https://evil.example/x.tgz', 'git+ssh://git@host/x.git', 'github:a/b', '../x', 'file:../x', 'kit@1 && rm -rf ~', "kit'", 'a/b/c', '']) {
      expect(installCommand(dir, { packages: [bad] })).toMatchObject({ error: expect.stringMatching(/^invalid_package/) });
    }
  });

  it('refuses a folder outside the worktree or without a package.json', () => {
    const dir = worktree({ 'package.json': '{}', 'docs/readme.md': 'x' });
    expect(installCommand(dir, { packages: ['kit'], folder: '../other' })).toMatchObject({ error: expect.stringMatching(/^invalid_folder/) });
    expect(installCommand(dir, { packages: ['kit'], folder: 'docs' })).toMatchObject({ error: expect.stringMatching(/^invalid_folder/) });
  });
});

describe('running the install', () => {
  it('runs on the host in the folder and returns the exit code and the end of the output', async () => {
    const dir = worktree();
    const run = vi.fn(async () => ({ exitCode: 0, stdout: 'added 1 package', stderr: '', durationMs: 5, timedOut: false }));
    expect(await runInstall(run, dir, { packages: ['kit@2'] })).toEqual({ ok: true, text: 'exit 0\nadded 1 package' });
    expect(run).toHaveBeenCalledWith("npm install 'kit@2'", expect.objectContaining({ cwd: dir }));
  });

  it('says why when the input is refused, without running anything', async () => {
    const run = vi.fn();
    expect(await runInstall(run, worktree(), { packages: ['https://x'] })).toMatchObject({ ok: false, text: expect.stringMatching(/^invalid_package/) });
    expect(run).not.toHaveBeenCalled();
  });
});

describe('the tool', () => {
  const std = getTemplate('standard');
  const sink = { submitOutput: async () => {}, askOperator: async () => '' };

  it('is offered only when the phase may install', () => {
    expect(buildPhaseTools(getPhase(std, 'implementation'), { ...sink, installPackages: async () => ({ ok: true, text: '' }) }).tools.map(t => t.name)).toContain('install_packages');
    expect(buildPhaseTools(getPhase(std, 'analysis'), sink).tools.map(t => t.name)).not.toContain('install_packages');
  });

  it('the system prompt of a write phase tells the agent to use it', () => {
    const ctx = (id: string): PhaseContext => ({ job: { ticketKey: 'A-1', alsoCovers: [], config: {} } as unknown as JobState, phase: getPhase(std, id), attemptNo: 1, repoName: 'app', ticket: 't', plan: null, verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [] });
    expect(buildSystemPrompt(ctx('implementation'))).toMatch(/add or upgrade a package, call `install_packages`/);
    expect(buildSystemPrompt(ctx('analysis'))).not.toMatch(/install_packages/);
  });
});
