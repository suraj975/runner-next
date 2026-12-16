// `npm run env:check`: which secrets the env files set, and never a value, so a person or an agent can confirm a token
// is in place without opening the file. `npm run env:check -- NAME ...` fails unless every name given is set.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envStatus, notSet } from './lib/env-status.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = ['runner.env', 'control-plane.env'].map(name => {
  const path = join(root, name);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : null;
  return { name, missing: text === null, rows: envStatus(readFileSync(join(root, 'examples', `${name}.example`), 'utf8'), text) };
});

for (const f of files) {
  process.stdout.write(`${f.name}${f.missing ? ' (no such file)' : ''}\n`);
  for (const r of f.rows) process.stdout.write(`  ${r.name.padEnd(28)}${r.state}\n`);
}
process.stdout.write('A value saved in Settings is not in these files and wins over them. Restart Runner Next after a change.\n');

const missing = notSet(files.map(f => f.rows), process.argv.slice(2));
if (missing.length) {
  process.stderr.write(`Not set: ${missing.join(', ')}\n`);
  process.exitCode = 1;
}
