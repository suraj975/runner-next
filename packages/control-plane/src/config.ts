import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { ALERT_KINDS, type AlertKind } from './alerts/registry.js';

export interface ControlPlaneConfig {
  dataDir: string;
  port: number;
  host: string;
  leaseTtlSeconds: number;
  features: { browser: boolean };
  /** Optional; the API token comes from the JIRA_API_TOKEN environment variable, never this file. */
  jira?: { baseUrl: string; email: string; fields: { acceptanceCriteria?: string; featureType?: string } };
  /** Where to tell the operator a job needs them; each target's secrets come from the environment. */
  alerts?: { uiUrl?: string; targets: Array<{ type: string; on: AlertKind[] } & Record<string, unknown>> };
}

const Schema = z.object({
  dataDir: z.string().refine(isAbsolute, 'must be an absolute path'),
  port: z.number().int().min(0).max(65535).default(4100),
  host: z.string().min(1).default('127.0.0.1'),
  leaseTtlSeconds: z.number().int().positive().default(90),
  features: z.object({ browser: z.boolean().default(false) }).strict().prefault({}),
  jira: z.object({
    baseUrl: z.string().refine(v => /^https:\/\/[^\s/]+/.test(v), 'must be an https URL'),
    email: z.string().min(3),
    fields: z.object({ acceptanceCriteria: z.string().optional(), featureType: z.string().optional() }).strict().prefault({}),
  }).strict().optional(),
  alerts: z.object({
    uiUrl: z.string().refine(v => /^https?:\/\/[^\s]+$/.test(v), 'must be an http(s) URL').optional(),
    targets: z.array(z.looseObject({ type: z.string().min(1), on: z.array(z.enum(ALERT_KINDS)).min(1) })).min(1),
  }).strict().optional(),
}).strict();

export function formatZodError(error: z.ZodError, file: string): string {
  return error.issues.map(i => {
    const keys = i.code === 'unrecognized_keys' ? i.keys.map(k => [...i.path, k].join('.')).join(', ') : i.path.join('.');
    return `${file}: ${keys || '(root)'}: ${i.message}`;
  }).join('\n');
}

export function parseConfig(raw: unknown, file = 'config'): ControlPlaneConfig {
  const parsed = Schema.safeParse(raw);
  if (!parsed.success) throw new Error(formatZodError(parsed.error, file));
  return parsed.data;
}

export function loadConfig(path: string): ControlPlaneConfig {
  return parseConfig(JSON.parse(readFileSync(path, 'utf8')), path);
}
