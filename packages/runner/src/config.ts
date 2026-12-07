import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';

/** The runner's own Codex home, signed in once with `codex login`; never the operator's `~/.codex`. */
export const codexHome = (cfg: Pick<RunnerConfig, 'dataDir'>) => join(cfg.dataDir, 'codex-home');

export interface RunnerConfig {
  controlPlaneUrl: string;
  token: string;
  name: string;
  dataDir: string;
  repoIds: string[];
  pollSeconds: number;
  maxActiveJobs: number;
  allowApiKey: boolean;
  providers: { claude: boolean; codex: boolean };
  /** Minutes without agent activity before one nudge, and again before the phase fails as stalled; 0 is off. */
  stallMinutes: number;
  /** Extra skill folders on this machine; a skill here overrides a bundled one of the same name. */
  skillsDir?: string;
}

const Schema = z.object({
  controlPlaneUrl: z.string().url(),
  token: z.string().min(1),
  name: z.string().min(1),
  dataDir: z.string().refine(isAbsolute, 'must be an absolute path'),
  repoIds: z.array(z.string().min(1)),
  pollSeconds: z.number().positive().default(2),
  maxActiveJobs: z.number().int().positive().default(2),
  allowApiKey: z.boolean().default(false),
  providers: z.object({ claude: z.boolean().default(true), codex: z.boolean().default(false) }).strict().prefault({}),
  stallMinutes: z.number().nonnegative().default(15),
  skillsDir: z.string().refine(isAbsolute, 'must be an absolute path').optional(),
}).strict();

export function loadRunnerConfig(path: string): RunnerConfig {
  const parsed = Schema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map(i => {
      const keys = i.code === 'unrecognized_keys' ? i.keys.map(k => [...i.path, k].join('.')).join(', ') : i.path.join('.');
      return `${path}: ${keys || '(root)'}: ${i.message}`;
    }).join('\n'));
  }
  return parsed.data;
}
