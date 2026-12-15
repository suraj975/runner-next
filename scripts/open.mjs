// `npm run open` (plan 41): signs this machine's browser in to the running Runner Next and opens the board, with a
// one-time code from the control plane's own CLI. Being able to run this here is the proof; no route is added.
// `--print` writes the link as the last line instead of opening it: the desktop app opens it in its own window (plan 53).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTROL_PLANE_URL, WEB_PORT, homeFor, subjectName } from './start-setup.mjs';
import { openConfig, signInLink } from './lib/sign-in.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const say = line => process.stdout.write(`[open] ${line}\n`);
const fail = line => { process.stderr.write(`[open] ${line}\n`); process.exit(1); };

let config;
try { config = openConfig({ argv: process.argv.slice(2), home: homeFor(process.env, homedir()) }); } catch (e) { fail(e.message); }
if (!existsSync(config)) fail(`no control plane config at ${config}. Start Runner Next again with npm start (or restart the service) so it records its config, or give it: npm run open -- --config <file>`);
try { if (!(await fetch(`${CONTROL_PLANE_URL}/healthz`)).ok) throw new Error(); } catch { fail('Runner Next is not running: start it with npm start, then run npm run open again.'); }

let code;
try {
  code = execFileSync(process.execPath, [join(root, 'packages/control-plane/dist/main.js'), '--config', config, 'sign-in-code', subjectName(userInfo().username)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
} catch (e) {
  const lines = String(e.stderr || e.message).split('\n').map(l => l.trim()).filter(Boolean);
  fail(`could not make a sign-in code with ${config}: ${lines.find(l => /error|ENOENT|EACCES/i.test(l)) ?? lines[0]}`);
}
const link = signInLink(`http://127.0.0.1:${WEB_PORT}`, code);
if (process.argv.includes('--print')) {
  process.stdout.write(link + '\n');
  process.exit(0);
}
const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
spawn(opener, [link], { stdio: 'ignore', detached: true })
  .on('error', () => say(`open this link to sign in (it works once, for ten minutes): ${link}`))
  .on('spawn', () => say('opened the board, signed in.'))
  .unref();
