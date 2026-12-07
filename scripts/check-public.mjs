// Fails when a file that would be published holds something private. Usage:
//   node scripts/check-public.mjs [folder] [--deny file]
// The folder defaults to this repository, where the files the export leaves out are skipped. The deny list, one
// word per line, defaults to .public-deny beside package.json; it is git-ignored because its words are the secret.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leaksIn } from './lib/leaks.mjs';

const NOT_PUBLISHED = /^(docs\/|spikes\/|KICKOFF\.md$|scripts\/export-public\.sh$|package-lock\.json$)/;

const args = process.argv.slice(2);
const denyAt = args.indexOf('--deny');
const denyFile = denyAt >= 0 ? args.splice(denyAt, 2)[1] : join(dirname(fileURLToPath(import.meta.url)), '..', '.public-deny');
const folder = resolve(args[0] ?? join(dirname(fileURLToPath(import.meta.url)), '..'));

const deny = existsSync(denyFile)
  ? readFileSync(denyFile, 'utf8').split('\n').map(w => w.trim()).filter(w => w && !w.startsWith('#'))
  : [];
const files = execFileSync('git', ['-C', folder, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(f => f && !NOT_PUBLISHED.test(f));

const leaks = files.flatMap(f => {
  const buf = readFileSync(join(folder, f));
  return buf.includes(0) ? [] : leaksIn(f, buf.toString('utf8'), deny);
});
for (const l of leaks) console.log(`${l.file}:${l.line}  ${l.kind}  ${l.text}`);
console.log(`${files.length} files checked, ${deny.length} denied words, ${leaks.length} finding(s).`);
process.exit(leaks.length ? 1 : 0);
