// `npm start` (plan 32): builds what is out of date, starts the control plane, the runner and the web UI, and opens
// the board already signed in. Ctrl-C stops all three. `--no-open` (the login service, plan 38) opens nothing and
// makes no sign-in code (`npm run open` makes one, plan 41); `--config` with `--runner-config` uses those files instead
// of ~/.runner-next.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir, hostname, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { CONTROL_PLANE_URL, WEB_PORT, ensureSetup, homeFor, nodeTooOld, subjectName } from './start-setup.mjs';
import { startArgs } from './lib/service-files.mjs';
import { signInLink, writeRunning } from './lib/sign-in.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;
const cpMain = join(root, 'packages/control-plane/dist/main.js');
const runnerMain = join(root, 'packages/runner/dist/main.js');
const vite = join(root, 'node_modules/vite/bin/vite.js');
const webUrl = `http://127.0.0.1:${WEB_PORT}`;

const say = line => process.stdout.write(`[start] ${line}\n`);
const fail = line => { process.stderr.write(`[start] ${line}\n`); process.exit(1); };

const portInUse = port => new Promise(resolve => {
  const s = createConnection({ host: '127.0.0.1', port });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});

const newest = path => {
  if (!existsSync(path)) return 0;
  const st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  return Math.max(0, ...readdirSync(path).filter(f => f !== 'node_modules' && f !== 'dist').map(f => newest(join(path, f))));
};

async function waitFor(url, what) {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 300));
  }
  fail(`${what} did not answer at ${url} within a minute; its output above says why.`);
}

let args;
try { args = startArgs(process.argv.slice(2)); } catch (e) { fail(e.message); }
if (process.platform === 'win32') fail('sandbox_available: Start Runner Next inside WSL2 with Linux Node, git, bwrap and socat.');
if (nodeTooOld(process.version)) fail(`Runner Next needs Node 22 or newer; this is ${process.version}.`);
try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { fail('git is not installed or not on the PATH.'); }
for (const port of [4100, WEB_PORT]) {
  if (await portInUse(port)) fail(`port ${port} is already in use. Stop what is using it (perhaps another Runner Next) and run npm start again.`);
}

say('building');
execFileSync('npm', ['run', 'build', '--silent'], { cwd: root, stdio: 'inherit' });
const webBuilt = newest(join(root, 'apps/web/dist/index.html'));
if (webBuilt < Math.max(newest(join(root, 'apps/web/src')), newest(join(root, 'apps/web/index.html')), newest(join(root, 'packages/core/src')))) {
  execFileSync(node, [vite, 'build', 'apps/web', '--logLevel', 'warn'], { cwd: root, stdio: 'inherit' });
}

const home = homeFor(process.env, homedir());
const setup = args.controlPlaneConfig
  ? { controlPlaneConfig: args.controlPlaneConfig, runnerConfig: args.runnerConfig, created: [] }
  : ensureSetup({
    home, hostname: hostname(),
    createRunnerToken: (config, subject) => execFileSync(node, [cpMain, '--config', config, 'create-token', 'runner', subject], { encoding: 'utf8' }).trim(),
  });
if (setup.created.length) say(`first start: wrote ${setup.created.join(' and ')} in ${home}`);

const children = [];
let stopping = false;

function run(name, args) {
  const child = spawn(node, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const out of [child.stdout, child.stderr]) createInterface({ input: out }).on('line', line => process.stdout.write(`[${name}] ${line}\n`));
  child.on('exit', code => { if (!stopping) { say(`${name} stopped (exit ${code}); stopping the rest`); void stop(1); } });
  children.push({ name, child });
}

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const { child } of [...children].reverse()) {
    if (child.exitCode !== null) continue;
    const gone = new Promise(r => child.once('exit', r));
    child.kill('SIGINT');
    await Promise.race([gone, new Promise(r => setTimeout(r, 10_000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  process.exit(code);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

const envFile = name => existsSync(join(root, name)) ? [`--env-file=${join(root, name)}`] : [];
run('control plane', [...envFile('control-plane.env'), cpMain, '--config', setup.controlPlaneConfig]);
await waitFor(`${CONTROL_PLANE_URL}/healthz`, 'the control plane');
mkdirSync(home, { recursive: true, mode: 0o700 });
writeRunning(home, resolve(setup.controlPlaneConfig));
run('runner', [...envFile('runner.env'), runnerMain, '--config', setup.runnerConfig]);
run('web', [vite, 'preview', 'apps/web', '--host', '127.0.0.1', '--port', String(WEB_PORT), '--strictPort']);
await waitFor(webUrl, 'the web UI');

if (args.open) {
  const code = execFileSync(node, [cpMain, '--config', setup.controlPlaneConfig, 'sign-in-code', subjectName(userInfo().username)], { encoding: 'utf8' }).trim();
  const link = signInLink(webUrl, code);
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  spawn(opener, [link], { stdio: 'ignore', detached: true }).on('error', () => say(`open this link to sign in: ${link}`)).unref();
  say(`Runner Next is running at ${webUrl}. Ctrl-C stops it.`);
} else say(`Runner Next is running at ${webUrl}. To sign a browser in: npm run open`);
if (JSON.parse(readFileSync(setup.runnerConfig, 'utf8')).repoIds?.length === 0) {
  say(`no repository yet: add one on the Repos page, put its id in "repoIds" in ${setup.runnerConfig}, and start again.`);
}
