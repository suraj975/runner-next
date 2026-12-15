import { z } from 'zod';
import { DEFAULT_SKILL_TEMPLATE, SKILL_PHASES, type SkillPhase } from './skills.js';
import { TEMPLATES } from './templates.js';
import { DomainSchema } from './domains.js';
import { PROVIDERS } from './schemas.js';

/** One app of the repository that can run against an environment's backend. */
export interface EnvironmentApp {
  name: string;
  command: string;
  port: number;
  path: string;
  startTimeoutSeconds: number;
  /** Repo path prefixes; a job that changed a file under one touches this app. */
  changedPaths: string[];
}

/**
 * A backend (UAT, Dev) and the apps that can run against it. `browserCheck`: `automatic` runs the browser check phase in a
 * headless browser; `operator` leaves it to the operator's own Chrome, for a backend whose sign-in the headless browser cannot reach.
 */
/** Where an environment lives, for the agent to look at (plan 52). `signIn`: a person must sign in to see it. */
export interface EnvironmentSite { name: string; url: string; signIn: boolean }

export interface Environment { name: string; apps: EnvironmentApp[]; sites: EnvironmentSite[]; browserCheck: 'automatic' | 'operator' }

export interface RepoProfile {
  path: string;
  defaultBase: string;
  preflight: Array<{ name: string; command: string; expect?: string }>;
  setup: string[];
  verify: Array<{ name: string; command: string }>;
  network: { allowedDomains: string[] };
  sandbox: { excludedCommands: string[] };
  ports: { from: number; to: number };
  forbiddenPaths: string[];
  /** Extra paths (prefixes) whose change means a person must approve the push, like CI files. */
  trustedPaths: string[];
  /** Git-ignored folders (like node_modules) brought from the checkout into each job worktree; `clone` is a private copy. */
  dependencyDirs: { paths: string[]; mode: 'clone' | 'symlink' };
  /** Repository path of the review guidelines, read at the base commit. */
  reviewGuidelines: string;
  /** The repository's own `.claude/skills/<name>/SKILL.md` to use, read at the base commit, with the phases each belongs to. */
  repoSkills: Array<{ name: string; phases: SkillPhase[] }>;
  /** Skills switched on (opt-in ones) or off (default ones) for every job on this repository; a job can still override. */
  skillSwitches: Record<string, boolean>;
  /** How to run the repo's apps for the preview and the browser check, one entry per backend they can talk to (UAT, Dev). */
  environments: Environment[];
  /** The environment a job uses unless it names another; the first one when unset. */
  defaultEnvironment?: string;
  /** The skill template jobs on this repo use unless a job names another. */
  skillTemplate: string;
  /** Instruction files (like CLAUDE.md) read at the base commit and given to the agent as project instructions. */
  instructionFiles: string[];
  /** `remote`: the HTTPS repository URL; defaults to the checkout's `origin`. */
  codeHost: { type: 'local' | 'azure-devops' | 'github'; remote?: string };
  /** `{key}` and `{summary}` (the Jira summary) make the PR title; repos whose PR gate wants another form set it. */
  pullRequest: { titleFormat: string };
  /**
   * The unattended browser check: which browser it drives, and whether a failed criterion sends the job to Fix
   * (`fix`, at most `maxFixRounds` times) or is only shown at the push approval (`report`). `everyRound`: after a change,
   * `changed` checks a passed criterion again only when the change can affect it (plan 48); `all` checks every one.
   */
  browserCheck: { tool: 'playwright' | 'chrome-devtools'; onFail: 'report' | 'fix'; maxFixRounds: number; everyRound: 'changed' | 'all' };
  /** The pipeline New job preselects, and `POST /jobs` uses when it names none. */
  defaultTemplate?: string;
  /**
   * What a new job on this repo starts with unless it says otherwise (plan 49). `agent` and `review` are
   * `provider:model`; `review: null` reviews with the job's agent.
   */
  jobDefaults?: { agent?: string; review?: string | null; autopilot?: boolean; subagents?: boolean };
}

export type BrowserCheckPolicy = Pick<RepoProfile['browserCheck'], 'onFail' | 'maxFixRounds'>;

const AgentEntry = z.string().regex(new RegExp(`^(${PROVIDERS.join('|')}):\\S+$`), `provider:model, the provider one of ${PROVIDERS.join(', ')}`);

const isAbsolute = (p: string) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
const isRegex = (s: string) => {
  try {
    new RegExp(s);
    return true;
  } catch {
    return false;
  }
};
const port = z.number().int().min(1).max(65535);

function siteUrl(u: string): boolean {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

export const RepoProfileSchema = z.object({
  path: z.string().refine(isAbsolute, 'must be an absolute path'),
  defaultBase: z.string().min(1).default('main'),
  preflight: z.array(z.object({
    name: z.string().min(1),
    command: z.string().min(1),
    expect: z.string().refine(isRegex, 'must be a valid regular expression').optional(),
  }).strict()).default([]),
  setup: z.array(z.string().min(1)).default([]),
  verify: z.array(z.object({ name: z.string().min(1), command: z.string().min(1) }).strict()).min(1),
  network: z.object({ allowedDomains: z.array(DomainSchema).default([]) }).strict().prefault({}),
  sandbox: z.object({ excludedCommands: z.array(z.string().min(1)).default([]) }).strict().prefault({}),
  ports: z.object({ from: port, to: port }).strict().refine(p => p.from <= p.to, 'ports.from must not exceed ports.to').default({ from: 5100, to: 5199 }),
  forbiddenPaths: z.array(z.string().min(1)).default(['.claude/', '.codex/', '.agents/']),
  trustedPaths: z.array(z.string().min(1)).default([]),
  dependencyDirs: z.object({
    paths: z.array(z.string().min(1)).default([]),
    mode: z.enum(['clone', 'symlink']).default('clone'),
  }).strict().prefault({}),
  reviewGuidelines: z.string().min(1).default('REVIEW.md'),
  repoSkills: z.array(z.object({
    name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'lowercase letters, digits, - and _'),
    phases: z.array(z.enum(SKILL_PHASES)).min(1),
  }).strict()).default([]),
  skillSwitches: z.record(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'a skill name'), z.boolean()).default({}),
  environments: z.array(z.object({
    name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,31}$/, 'letters, digits, space, - and _'),
    apps: z.array(z.object({
      name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/, 'letters, digits, - and _'),
      command: z.string().min(1),
      port,
      path: z.string().startsWith('/').default('/'),
      startTimeoutSeconds: z.number().int().positive().max(900).default(120),
      changedPaths: z.array(z.string().min(1)).default([]),
    }).strict()),
    sites: z.array(z.object({
      name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,31}$/, 'letters, digits, space, - and _'),
      url: z.string().max(300).refine(siteUrl, 'an https address with no user or password in it'),
      signIn: z.boolean(),
    }).strict()).max(10).default([]),
    browserCheck: z.enum(['automatic', 'operator']).default('automatic'),
  }).strict().refine(e => e.apps.length + e.sites.length > 0, 'an environment needs an app to run or a site to visit')).default([]),
  defaultEnvironment: z.string().min(1).optional(),
  skillTemplate: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'a template name').default(DEFAULT_SKILL_TEMPLATE),
  instructionFiles: z.array(z.string().min(1).refine(p => !p.startsWith('/') && !p.split('/').includes('..'), 'must be a path inside the repository')).default(['CLAUDE.md', 'AGENTS.md']),
  codeHost: z.object({
    type: z.enum(['local', 'azure-devops', 'github']).default('local'),
    remote: z.string().refine(v => /^https:\/\/\S+$/.test(v), 'must be an HTTPS URL').optional(),
  }).strict().prefault({}),
  pullRequest: z.object({
    titleFormat: z.string().refine(f => f.includes('{key}'), 'must contain {key}').default('{key}: {summary}'),
  }).strict().prefault({}),
  browserCheck: z.object({
    tool: z.enum(['playwright', 'chrome-devtools']).default('playwright'),
    onFail: z.enum(['report', 'fix']).default('report'),
    maxFixRounds: z.number().int().min(1).max(5).default(2),
    everyRound: z.enum(['changed', 'all']).default('changed'),
  }).strict().prefault({}),
  defaultTemplate: z.string().refine(t => t in TEMPLATES, `must be one of the pipelines: ${Object.keys(TEMPLATES).join(', ')}`).optional(),
  jobDefaults: z.object({
    agent: AgentEntry.optional(),
    review: AgentEntry.nullable().optional(),
    autopilot: z.boolean().optional(),
    subagents: z.boolean().optional(),
  }).strict().optional(),
}).strict().superRefine((p, ctx) => {
  const names = p.environments.map(e => e.name);
  if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', path: ['environments'], message: 'each environment name may appear once' });
  p.environments.forEach((e, i) => {
    if (new Set(e.apps.map(a => a.name)).size !== e.apps.length) ctx.addIssue({ code: 'custom', path: ['environments', i, 'apps'], message: 'each app name may appear once in an environment' });
    if (new Set(e.apps.map(a => a.port)).size !== e.apps.length) ctx.addIssue({ code: 'custom', path: ['environments', i, 'apps'], message: 'each port may be used once in an environment' });
  });
  if (p.defaultEnvironment !== undefined && !names.includes(p.defaultEnvironment)) {
    ctx.addIssue({ code: 'custom', path: ['defaultEnvironment'], message: `must be one of the environments: ${names.join(', ') || 'none listed'}` });
  }
}) as unknown as z.ZodType<RepoProfile, unknown>;

/** The environment a job runs its app in: the one it names, else the repo's default; null when the repo has none or the name is unknown. */
export function resolveEnvironment(profile: Pick<RepoProfile, 'environments' | 'defaultEnvironment'>, name: string | null | undefined): Environment | null {
  const wanted = name ?? profile.defaultEnvironment ?? profile.environments[0]?.name;
  return profile.environments.find(e => e.name === wanted) ?? null;
}

/** The apps a change touches: those with a `changedPaths` prefix over a changed file; the first app when none match. */
export function touchedApps(environment: Environment, changedFiles: string[]): EnvironmentApp[] {
  const touched = environment.apps.filter(a => a.changedPaths.some(prefix => changedFiles.some(f => f.startsWith(prefix))));
  return touched.length > 0 ? touched : environment.apps.slice(0, 1);
}

/** The hosts of the sites that need no sign-in: a job on the repo may fetch them (plan 52). */
export function openSiteHosts(profile: Pick<RepoProfile, 'environments'>): string[] {
  return [...new Set(profile.environments.flatMap(e => e.sites.filter(x => !x.signIn).map(x => new URL(x.url).hostname)))];
}
