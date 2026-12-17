#!/usr/bin/env node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { couldNotStart, run } from './exec.js';
import { initWindows } from './windows/load.js';

/**
 * A test check for a repo whose suite has failures on this machine that have nothing to do with the job (Windows paths
 * on a Mac, say): it fails only when a test fails that is not on the repo's known-failures list.
 */

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** Failed tests in a TRX file, each as `<class>.<test name>`, parameters included. */
export function failedTests(trx: string): string[] {
  const classOf = new Map<string, string>();
  for (const m of trx.matchAll(/<UnitTest\s[^>]*\bid="([^"]+)"[^>]*>[\s\S]*?<TestMethod\s([^>]*)\/?>/g)) {
    classOf.set(m[1]!, decode(attr(` ${m[2]!}`, 'className') ?? ''));
  }
  const failed: string[] = [];
  for (const m of trx.matchAll(/<UnitTestResult\s[^>]*>/g)) {
    if (attr(m[0], 'outcome') !== 'Failed') continue;
    const cls = classOf.get(attr(m[0], 'testId') ?? '');
    const name = decode(attr(m[0], 'testName') ?? '');
    failed.push(cls ? `${cls}.${name}` : name);
  }
  return failed;
}

const readList = (file: string) => existsSync(file)
  ? readFileSync(file, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  : [];

const tail = (s: string, lines = 60) => s.trimEnd().split('\n').slice(-lines).join('\n');

/** Runs `command` with `TRX` set to the results path it must write, and compares the failures with `knownFile`. */
export async function knownFailuresCheck(a: { command: string; knownFile: string; cwd: string; record?: boolean }): Promise<{ exitCode: number; output: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'rn-trx-'));
  try {
    const trxPath = join(dir, 'results.trx');
    const r = await run(a.command, { cwd: a.cwd, env: { TRX: trxPath }, timeoutMs: 30 * 60_000, maxOutputBytes: 2 * 1024 * 1024 }).catch(couldNotStart);
    if (!existsSync(trxPath)) return { exitCode: r.exitCode || 1, output: `The tests did not run (no results file).\n${tail(`${r.stdout}\n${r.stderr}`)}` };
    const failed = failedTests(readFileSync(trxPath, 'utf8'));
    if (a.record) {
      writeFileSync(a.knownFile, `# Tests that fail on this machine before any change; recorded ${new Date().toISOString().slice(0, 10)}.\n${failed.join('\n')}\n`);
      return { exitCode: 0, output: `Recorded ${failed.length} known failure(s) in ${a.knownFile}.` };
    }
    const known = new Set(readList(a.knownFile));
    const fresh = failed.filter(f => !known.has(f));
    const failing = new Set(failed);
    const nowPass = [...known].filter(k => !failing.has(k));
    const lines: string[] = [];
    if (fresh.length) lines.push(`${fresh.length} new failing test(s), not on the known-failures list:`, ...fresh.map(f => `- ${f}`), '', tail(r.stdout, 120));
    else lines.push(`No new failures. ${failed.length} known failure(s) on this machine, listed in ${a.knownFile}.`);
    if (nowPass.length) lines.push('', ...nowPass.map(k => `now passes: ${k}`));
    return { exitCode: fresh.length ? 1 : 0, output: lines.join('\n') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const args = process.argv.slice(2);
  const sep = args.indexOf('--');
  const known = args[args.indexOf('--known') + 1];
  if (sep < 0 || !args.includes('--known') || !known) {
    process.stderr.write('usage: runner-next-known-failures --known <file> [--record] -- <test command writing a TRX file to $TRX>\n');
    process.exit(2);
  }
  // A process of its own: without this `run` falls back to /bin/sh, which Windows does not have (Git Bash instead).
  await initWindows();
  const r = await knownFailuresCheck({ command: args.slice(sep + 1).join(' '), knownFile: known, cwd: process.cwd(), record: args.includes('--record') });
  process.stdout.write(`${r.output}\n`);
  process.exit(r.exitCode);
}
