import { describe, it, expect } from 'vitest';
import {
  decide, decideRunner, reduce, replay, RepoProfileSchema, resolveEnvironment, touchedApps, applySkillTemplate, SHIPPED_TEMPLATES, SkillTemplateSchema, CommandError,
  type JobState, type OperatorCommand, type LeaseView, type Skill,
} from '../src/index.js';
import { user, runner, upTo, config, JOB } from './fixtures.js';

const ctx = { now: '2026-01-01T00:00:01.000Z', actor: user };
const lease: LeaseView = { holderId: 'r1', generation: 1, driver: 'daemon' };
const apply = (s: JobState, cmd: OperatorCommand) => decide(s, cmd, ctx).reduce(reduce, s);
const verify = [{ name: 't', command: 'true' }];
const admin = (script: string) => ({ name: 'admin', command: `pnpm admin:${script}`, port: 5055, changedPaths: ['apps/admin-portal/'] });
const portal = (script: string) => ({ name: 'portal', command: `pnpm portal:${script}`, port: 5056, changedPaths: ['apps/customer-portal/'] });
const envs = [
  { name: 'UAT', apps: [admin('uat'), portal('uat')] },
  { name: 'Dev', apps: [admin('dev'), portal('dev'), { name: 'gov', command: 'pnpm gov:dev', port: 5054 }] },
];

describe('environments', () => {
  it('a profile lists environments with a default; the first is the default when none is named', () => {
    const p = RepoProfileSchema.parse({ path: '/r', verify, environments: envs, defaultEnvironment: 'UAT' });
    expect(p.environments[1]!.apps).toEqual([
      { name: 'admin', command: 'pnpm admin:dev', port: 5055, path: '/', startTimeoutSeconds: 120, changedPaths: ['apps/admin-portal/'] },
      { name: 'portal', command: 'pnpm portal:dev', port: 5056, path: '/', startTimeoutSeconds: 120, changedPaths: ['apps/customer-portal/'] },
      { name: 'gov', command: 'pnpm gov:dev', port: 5054, path: '/', startTimeoutSeconds: 120, changedPaths: [] },
    ]);
    expect(resolveEnvironment(p, null)?.name).toBe('UAT');
    expect(resolveEnvironment(p, 'Dev')?.apps[0]!.command).toBe('pnpm admin:dev');
    expect(resolveEnvironment(p, 'Prod')).toBeNull();
    expect(resolveEnvironment(RepoProfileSchema.parse({ path: '/r', verify, environments: envs }), null)?.name).toBe('UAT');
    expect(resolveEnvironment(RepoProfileSchema.parse({ path: '/r', verify }), null)).toBeNull();
  });

  it('rejects a default that is not listed and two environments with one name', () => {
    expect(() => RepoProfileSchema.parse({ path: '/r', verify, environments: envs, defaultEnvironment: 'Prod' })).toThrow(/defaultEnvironment/);
    expect(() => RepoProfileSchema.parse({ path: '/r', verify, environments: [envs[0], envs[0]] })).toThrow(/once/);
    expect(() => RepoProfileSchema.parse({ path: '/r', verify, preview: { command: 'x', port: 1 } })).toThrow();
  });

  it('an environment needs at least one app, with a name and a port used once in it; the old shape is refused', () => {
    const one = (apps: unknown[]) => () => RepoProfileSchema.parse({ path: '/r', verify, environments: [{ name: 'UAT', apps }] });
    expect(one([])).toThrow();
    expect(one([admin('uat'), { ...portal('uat'), name: 'admin' }])).toThrow(/each app name may appear once/);
    expect(one([admin('uat'), { ...portal('uat'), port: 5055 }])).toThrow(/each port may be used once/);
    expect(one([admin('uat'), portal('uat')])).not.toThrow();
    expect(() => RepoProfileSchema.parse({ path: '/r', verify, environments: [{ name: 'UAT', command: 'pnpm admin:uat', port: 5055 }] })).toThrow();
    expect(() => RepoProfileSchema.parse({ path: '/r', verify, environments: [{ name: 'UAT', apps: [admin('uat')] }, { name: 'Dev', apps: [admin('dev')] }] })).not.toThrow();
  });

  it('a job touches the apps whose paths hold a changed file; the first app when none match', () => {
    const dev = resolveEnvironment(RepoProfileSchema.parse({ path: '/r', verify, environments: envs }), 'Dev')!;
    const names = (files: string[]) => touchedApps(dev, files).map(a => a.name);
    expect(names(['apps/customer-portal/src/a.ts'])).toEqual(['portal']);
    expect(names(['apps/customer-portal/src/a.ts', 'apps/admin-portal/b.ts', 'README.md'])).toEqual(['admin', 'portal']);
    expect(names(['packages/shared/x.ts'])).toEqual(['admin']);
    expect(names(['apps/admin-portal-old/x.ts'])).toEqual(['admin']);
    expect(names([])).toEqual(['admin']);
  });

  it('a job keeps its environment and start branch; changing the environment restarts a running preview', () => {
    const created = decide(null, { type: 'createJob', jobId: JOB, ticketKey: 'ABC-1', repoId: 'repo-1', templateId: 'standard', config: { ...config, environment: 'UAT' }, baseBranch: 'release/29' }, ctx);
    const s0 = created.reduce(reduce, null as JobState | null) as JobState;
    expect(s0.baseBranch).toBe('release/29');
    expect(s0.config.environment).toBe('UAT');
    expect(replay(upTo(1)).baseBranch).toBeNull();

    const waiting = replay(upTo(13));
    const report = (st: JobState, events: Array<Record<string, unknown>>) => decideRunner(st, lease, { type: 'report', generation: 1, phaseRunId: null, events: events as never }, { now: ctx.now, actor: runner }).reduce(reduce, st);
    let up = apply(apply(apply(waiting, { type: 'previewStart', app: 'admin' }), { type: 'previewStart', app: 'portal' }), { type: 'previewStart', app: 'gov' });
    up = report(up, [{ type: 'preview.ready', app: 'admin', url: 'http://localhost:5055/' }, { type: 'preview.failed', app: 'gov', reason: 'exited', detail: 'x' }]);
    const switched = apply(up, { type: 'configure', config: { environment: 'Dev' } }).previews;
    expect(switched.admin).toEqual({ status: 'starting', url: null, detail: null });
    expect(switched.portal!.status).toBe('starting');
    expect(switched.gov!.status).toBe('failed');
    expect(apply(up, { type: 'configure', config: { model: 'opus' } }).previews.admin!.status).toBe('ready');
    expect(apply(waiting, { type: 'configure', config: { environment: 'Dev' } }).previews).toEqual({});
  });

  it('a start branch must be a branch name', () => {
    try {
      decide(null, { type: 'createJob', jobId: JOB, ticketKey: 'ABC-1', repoId: 'repo-1', templateId: 'standard', config, baseBranch: '-x; rm' }, ctx);
      expect.unreachable();
    } catch (e) {
      expect((e as CommandError).code).toBe('invalid_config');
    }
  });
});

describe('skill templates', () => {
  const skill = (name: string, d = true): Skill => ({ name, description: name, phases: ['implementation'], default: d, content: '', source: 'bundled' } as Skill);
  const all = new Map([['a', skill('a')], ['b', skill('b')], ['c', skill('c', false)], ['repo-x', skill('repo-x')]]);

  it('ships a standard workflow and a starter set, both free of any one company\'s knowledge', () => {
    expect(SHIPPED_TEMPLATES.map(t => t.name)).toEqual(['standard', 'starter']);
    expect(SHIPPED_TEMPLATES[0]!.skills).toEqual(['plan-from-ticket', 'use-existing-components', 'tdd-vertical-slices', 'verify-before-reporting', 'diagnose-before-fixing', 'review-against-plan', 'frontend-quality']);
    expect(SHIPPED_TEMPLATES[1]!.skills).not.toContain('use-existing-components');
  });

  it('a skill outside the template is off by default; repo skills and opt-in skills inside it keep their default', () => {
    const out = applySkillTemplate(all, ['a', 'c'], new Set(['repo-x']));
    expect([...out.values()].filter(s => s.default).map(s => s.name)).toEqual(['a', 'repo-x']);
    expect(out.get('b')).toBeDefined();
    expect(out.get('c')!.default).toBe(false);
  });

  it('validates a template', () => {
    expect(SkillTemplateSchema.safeParse({ name: 'team-a', title: 'Team A', description: '', skills: ['a'] }).success).toBe(true);
    expect(SkillTemplateSchema.safeParse({ name: 'Team A', title: 'x', description: '', skills: [] }).success).toBe(false);
  });

  it('a profile names its template, standard by default', () => {
    expect(RepoProfileSchema.parse({ path: '/r', verify }).skillTemplate).toBe('standard');
  });
});
