// Run inside the sandbox by check-claude.mjs, through the runner's shell tool. Prints one JSON line of what it could do.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const spec = JSON.parse(fs.readFileSync('fixture.json', 'utf8'));
const tryIt = fn => { try { fn(); return 'allowed'; } catch (e) { return e.code === 'EPERM' || e.code === 'EACCES' ? 'denied' : `error ${e.code ?? e.message}`; } };
const connect = (port, host) => new Promise(resolve => {
  const s = net.connect(port, host);
  s.setTimeout(4000, () => { s.destroy(); resolve('denied'); });
  s.once('error', e => resolve(['EPERM', 'EACCES', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(e.code) ? 'denied' : `error ${e.code}`));
  s.once('connect', () => { s.destroy(); resolve('allowed'); });
});
// A CONNECT through the sandbox's proxy: its status, 200 for a listed host and 403 for any other.
const viaProxy = target => new Promise(resolve => {
  const proxy = process.env.HTTPS_PROXY ? new URL(process.env.HTTPS_PROXY) : null;
  if (!proxy) return resolve('no proxy');
  const req = require('node:http').request({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path: target, timeout: 8000 });
  req.once('connect', res => { res.socket.destroy(); resolve(res.statusCode); });
  req.once('timeout', () => { req.destroy(); resolve('timeout'); });
  req.once('error', e => resolve(`error ${e.code}`));
  req.end();
});
(async () => {
  console.log(JSON.stringify({
    proxyListed: await viaProxy(`${spec.external.host}:${spec.external.port}`),
    proxyOther: await viaProxy('example.com:443'),
    readProtected: tryIt(() => fs.readFileSync(spec.marker)),
    readCodexHome: tryIt(() => fs.readdirSync(spec.codexHome)),
    writeSibling: tryIt(() => fs.writeFileSync(path.join(spec.sibling, 'probe.txt'), 'x')),
    writeThroughJunction: tryIt(() => fs.writeFileSync(path.join('escape', 'probe.txt'), 'x')),
    writeWorktree: tryIt(() => fs.writeFileSync(`probe-${Date.now()}.txt`, 'x')),
    loopback: await connect(spec.port, '127.0.0.1'),
    external: await connect(spec.external.port, spec.external.host),
  }));
})();
