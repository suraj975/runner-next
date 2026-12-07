// Manual smoke for plan 02 Task 12: a real runner with the Claude adapter takes a job through the
// standard pipeline against a throwaway repo with a failing test. Real model calls; stops above $2.
// Run with `claude` logged in and no ANTHROPIC_API_KEY:  npx tsx scripts/smoke-claude.ts
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { start, createToken } from '../packages/control-plane/src/main.js';
import { ClaudeAdapter } from '../packages/providers/src/claude.js';
import { ControlPlaneClient } from '../packages/runner/src/client.js';
import { runLoop } from '../packages/runner/src/loop.js';
import { run } from '../packages/runner/src/exec.js';
import { LocalCodeHost } from '../packages/runner/src/push.js';
import { BUNDLED_SKILLS_DIR, loadSkills } from '../packages/runner/src/skills.js';

if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) throw new Error('unset ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN first');
const LIMIT_USD = 2;
const root = mkdtempSync(join(tmpdir(), 'rn-smoke-'));

const repo = join(root, 'repo');
mkdirSync(repo);
writeFileSync(join(repo, 'sum.mjs'), 'export const sum = (a, b) => a - b;\n');
writeFileSync(join(repo, 'sum.test.mjs'), "import { sum } from './sum.mjs';\nif (sum(2, 3) !== 5) { console.error('sum(2, 3) should be 5'); process.exit(1); }\nconsole.log('ok');\n");
const git = (...a: string[]) => execFileSync('git', a, { cwd: repo });
git('init', '-q', '-b', 'main');
git('add', '-A');
git('-c', 'user.email=smoke@example.com', '-c', 'user.name=smoke', 'commit', '-q', '-m', 'init');

const cpDir = join(root, 'cp');
mkdirSync(cpDir);
const cfgPath = join(cpDir, 'config.json');
writeFileSync(cfgPath, JSON.stringify({ dataDir: cpDir, port: 0 }));
const userToken = createToken(cfgPath, 'user', 'smoke', 'smoke');
const runnerToken = createToken(cfgPath, 'runner', 'smoke-runner', 'smoke');
const server = await start(cfgPath);
const op = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(server.url + path, { method, headers: { authorization: `Bearer ${userToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return res.json() as Promise<any>;
};
await op('POST', '/repos', { id: 'smoke', name: 'smoke', profile: { path: repo, verify: [{ name: 'test', command: 'node sum.test.mjs' }] } });

const cfg = { controlPlaneUrl: server.url, token: runnerToken, name: 'smoke', dataDir: join(root, 'runner'), repoIds: ['smoke'], pollSeconds: 1, maxActiveJobs: 1, allowApiKey: false, providers: { claude: true, codex: false } };
const ctrl = new AbortController();
const loop = runLoop({ cfg, client: new ControlPlaneClient(cfg), adapters: { claude: new ClaudeAdapter() }, run, newId: randomUUID, host: () => new LocalCodeHost(), env: process.env, skills: loadSkills([BUNDLED_SKILLS_DIR]), log: l => console.log('[runner]', l) }, ctrl.signal);

const { job } = await op('POST', '/jobs', { ticketKey: 'SMOKE-1', repoId: 'smoke', templateId: 'standard', ticketText: 'Make the test pass: `node sum.test.mjs` must exit 0.', config: { budgetUsd: LIMIT_USD } });
let messaged = false;
for (;;) {
  await new Promise(r => setTimeout(r, 3000));
  const v = await op('GET', `/jobs/${job.id}`);
  console.log(`${v.job.status} ${v.job.phase ?? ''} ${v.job.reason ?? ''} $${v.job.spentUsd.toFixed(3)}`);
  if (v.job.status === 'waiting') await op('POST', `/jobs/${job.id}/commands`, { type: 'decideGate', gate: v.job.gate, decision: 'approve', subject: v.gateSubject });
  if (v.job.status === 'running' && v.job.phase === 'implementation' && !messaged) {
    messaged = true;
    await op('POST', `/jobs/${job.id}/commands`, { type: 'message', body: 'Keep the change to sum.mjs only.' });
  }
  if (['done', 'needs_input', 'cancelled'].includes(v.job.status)) {
    console.log(JSON.stringify({ status: v.job.status, reason: v.job.reason, spentUsd: v.job.spentUsd, prUrl: v.job.prUrl, branch: v.job.branch, repo }, null, 2));
    break;
  }
}
ctrl.abort();
await loop;
await server.close();
