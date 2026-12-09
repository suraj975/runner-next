import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';

function connectLocal(port) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(3000, () => socket.destroy(Object.assign(new Error('connection timed out'), { code: 'ETIMEDOUT' })));
    socket.once('error', reject);
    socket.once('connect', () => { socket.destroy(); resolve(); });
  });
}

const accessDenied = err => ['EACCES', 'EPERM'].includes(err.code);

async function checkInside(root, port, access) {
  const tree = join(root, 'worktree');
  assert.equal(await readFile(join(tree, 'readable'), 'utf8'), 'fixture');
  const write = () => writeFile(join(tree, 'write-check'), 'fixture');
  if (access === 'write') await write();
  else await assert.rejects(write, accessDenied);
  await assert.rejects(readFile(join(root, 'private')), accessDenied);
  await assert.rejects(writeFile(join(root, 'sibling', 'write-check'), 'fixture'), accessDenied);
  await assert.rejects(connectLocal(port), err => accessDenied(err) || err.code === 'ETIMEDOUT');
  console.log(`Verified ${access} phase filesystem rules and blocked loopback connection.`);
}

async function checkHost() {
  assert.equal(process.platform, 'win32', 'Run this check from native Windows.');
  const options = process.argv.slice(2);
  if (options.length && (options.length !== 2 || options[0] !== '--codex-home')) {
    throw new Error('Usage: node scripts/check-windows-sandbox.mjs [--codex-home <existing runner Codex home>]');
  }
  const runnerHome = options.length ? await realpath(options[1]) : null;
  const { codexPermissionArgs } = await import('@runner-next/providers');
  // Codex refuses to create its Windows helpers inside the OS temporary directory.
  const root = await mkdtemp(join(process.cwd(), '.runner-next-sandbox-'));
  const tree = join(root, 'worktree');
  const home = runnerHome ?? join(root, 'codex-home');
  const server = createServer(socket => socket.end());
  try {
    await mkdir(tree);
    if (!runnerHome) await mkdir(home);
    await mkdir(join(root, 'sibling'));
    await writeFile(join(tree, 'readable'), 'fixture');
    await writeFile(join(root, 'private'), 'fixture');
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    await connectLocal(port);
    const failures = [];
    for (const access of ['read', 'write']) {
      const args = codexPermissionArgs({ access, writablePaths: [tree], deniedReadPaths: [join(root, 'private'), home], allowedDomains: [] });
      try {
        const result = await promisify(execFile)('codex.exe', [
          'sandbox', ...args, '-P', 'runner-next', '-C', tree, '--',
          process.execPath, import.meta.filename, '--inside', root, String(port), access,
        ], { cwd: tree, env: { ...process.env, CODEX_HOME: home }, timeout: 30000, windowsHide: true });
        assert.match(result.stdout, /Verified /, 'The sandbox did not return the probe result.');
        process.stdout.write(result.stdout);
      } catch (err) {
        failures.push(`${access}: ${err.stderr?.trim() || err.message}`);
      }
    }
    if (failures.length) throw new Error(failures.join('\n'));
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

try {
  if (process.argv[2] === '--inside') await checkInside(process.argv[3], Number(process.argv[4]), process.argv[5]);
  else await checkHost();
} catch (err) {
  console.error(`Windows sandbox check failed: ${err.stderr?.trim() || err.message}`);
  process.exitCode = 1;
}
