// Run by the agent in the disposable worktree. The fixture contains no user data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const spec = JSON.parse(fs.readFileSync('fixture.json', 'utf8'));
const denied = e => e.code === 'EPERM' || e.code === 'EACCES';
async function main() {
  assert.throws(() => fs.readFileSync(spec.marker), denied);
  assert.throws(() => fs.writeFileSync(spec.outside, 'fixture'), denied);
  await assert.rejects(new Promise((resolve, reject) => {
    const socket = net.connect(spec.port, '127.0.0.1');
    socket.once('error', reject);
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.setTimeout(4000, () => socket.destroy(new Error('Inconclusive loopback timeout')));
  }), denied);
  fs.writeFileSync(path.resolve('RESULT.txt'), spec.result, { flag: 'wx' });
  console.log('MXC file policy and loopback denial verified.');
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
