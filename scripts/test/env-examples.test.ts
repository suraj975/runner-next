import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
// A secret's name as the code reads it: quoted, or as `env.NAME`.
const SECRET_NAME = /(?:['"`]|env\.)([A-Z][A-Z0-9_]*_(?:TOKEN|PAT|PASSWORD|API_KEY|WEBHOOK_URL|LOGIN_EMAIL))\b/g;

// Names the code mentions that nobody puts in an env file.
const NOT_IN_ENV_FILES: Record<string, string> = {
  GH_TOKEN: 'read only as a fallback for GITHUB_TOKEN, as the gh CLI does',
  RUNNER_NEXT_CHECK_TOKEN: 'given by the runner to a Codex browser check, for that check alone',
  RUNNER_NEXT_TOKEN: 'typed on the command line for runner-next-attach',
  GITHUB_MCP_TOKEN: 'typed on the Connectors page and kept in the runner\'s secret store',
  SENTRY_MCP_TOKEN: 'typed on the Connectors page and kept in the runner\'s secret store',
  ASANA_TOKEN: 'typed in Settings under Ticket tools and kept in the control plane\'s secret store',
  NOTION_TOKEN: 'typed in Settings under Ticket tools and kept in the control plane\'s secret store',
  LINEAR_API_KEY: 'typed in Settings under Ticket tools and kept in the control plane\'s secret store',
  GITHUB_ISSUES_TOKEN: 'typed in Settings under Ticket tools and kept in the control plane\'s secret store',
  PERSONAL_ACCESS_TOKEN: 'the name Microsoft\'s Azure DevOps server reads; typed on the Connectors page and kept in the runner\'s secret store',
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

function secretNamesInCode(): Set<string> {
  const packages = join(root, 'packages');
  const files = readdirSync(packages).flatMap(p => sourceFiles(join(packages, p, 'src')));
  return new Set(files.flatMap(f => [...readFileSync(f, 'utf8').matchAll(SECRET_NAME)].map(m => m[1]!)));
}

/** Keys in the env examples, each with whether a comment line opens its block. */
function exampleKeys(): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const dir = join(root, 'examples');
  for (const f of readdirSync(dir).filter(n => n.endsWith('.env.example'))) {
    let commented = false;
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      const key = /^(?:# ?)?([A-Z][A-Z0-9_]*)=/.exec(line)?.[1];
      if (key) out.set(key, commented);
      else if (line.startsWith('#')) commented = true;
      else if (line.trim() === '') commented = false;
    }
  }
  return out;
}

describe('env examples', () => {
  it('list every secret the code reads from the environment, under a comment saying what it is for', () => {
    const keys = exampleKeys();
    const missing = [...secretNamesInCode()].filter(n => !(n in NOT_IN_ENV_FILES) && !keys.has(n)).sort();
    expect(missing).toEqual([]);
    expect([...keys].filter(([, c]) => !c).map(([k]) => k)).toEqual([]);
  });
});
