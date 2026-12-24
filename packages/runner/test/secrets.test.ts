import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMcpServer } from '@runner-next/core';
import { applyPendingSecrets, createSecretStore, FileSecretStore, KeychainSecretStore, spawnSecurity, type PendingSecret } from '../src/secrets.js';
import { McpEnvMissingError, sessionMcpServers, withoutMcpEnv } from '../src/mcp-servers.js';
import { tempDir } from './gitutil.js';

/**
 * A stand-in for /usr/bin/security: it keeps items in a JSON file beside it and writes every argument list it was
 * started with to argv.log. The real command and the real keychain are never used.
 */
const FAKE_SECURITY = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const dir = path.dirname(process.argv[1]);
const file = path.join(dir, 'items.json');
const items = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const save = all => fs.writeFileSync(file, JSON.stringify(all));
const cut = () => fs.existsSync(path.join(dir, 'limit')) ? Number(fs.readFileSync(path.join(dir, 'limit'), 'utf8')) : Infinity;
fs.appendFileSync(path.join(dir, 'argv.log'), JSON.stringify(process.argv.slice(2)) + '\\n');
const flag = (args, f) => args[args.indexOf(f) + 1];
function command(args) {
  const all = items();
  const key = flag(args, '-s') + '\\u0000' + flag(args, '-a');
  if (args[0] === 'add-generic-password') {
    if (key in all && !args.includes('-U')) return 45;
    all[key] = flag(args, '-w').slice(0, cut());
    save(all);
    return 0;
  }
  if (args[0] === 'find-generic-password') {
    if (!(key in all)) return 44;
    process.stdout.write(all[key] + '\\n');
    return 0;
  }
  if (args[0] === 'delete-generic-password') {
    if (!(key in all)) return 44;
    delete all[key];
    save(all);
    return 0;
  }
  if (args[0] === 'dump-keychain') {
    for (const k of Object.keys(all)) {
      const [svce, acct] = k.split('\\u0000');
      process.stdout.write('keychain: "/Users/x/Library/Keychains/login.keychain-db"\\nversion: 512\\nclass: "genp"\\nattributes:\\n    0x00000007 <blob>="' + svce + '"\\n    "acct"<blob>="' + acct + '"\\n    "cdat"<timedate>=0x32303236  "2026\\\\000"\\n    "svce"<blob>="' + svce + '"\\n');
    }
    return 0;
  }
  return 2;
}
const words = line => [...line.matchAll(/"([^"]*)"|(\\S+)/g)].map(m => m[1] ?? m[2]);
if (process.argv[2] === '-i') {
  let input = '';
  process.stdin.setEncoding('utf8').on('data', t => { input += t; }).on('end', () => {
    for (const line of input.split('\\n')) if (line.trim()) command(words(line));
  });
} else {
  process.exitCode = command(process.argv.slice(2));
}
`;

function fakeSecurity() {
  const dir = tempDir('rn-security-');
  const bin = join(dir, 'security');
  writeFileSync(bin, FAKE_SECURITY, { mode: 0o755 });
  return {
    dir, run: spawnSecurity(bin),
    argv: () => readFileSync(join(dir, 'argv.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as string[]),
    items: () => JSON.parse(readFileSync(join(dir, 'items.json'), 'utf8')) as Record<string, string>,
  };
}

const VALUE = 'figd_s3cr3t "quoted" \\ back$lash \'single\' and spaces';

describe('the keychain store, against a fake security command', () => {
  it.skipIf(process.platform === 'win32')('writes a value through `security -i` on standard input, never as an argument, and reads it back', async () => {
    const fake = fakeSecurity();
    const store = new KeychainSecretStore('my-mac', fake.run);
    await store.set('FIGMA_API_KEY', VALUE);
    expect(await store.get('FIGMA_API_KEY')).toBe(VALUE);
    expect(fake.argv()[0]).toEqual(['-i']);
    const everyArgument = fake.argv().flat().join(' ');
    expect(everyArgument).not.toContain('figd_s3cr3t');
    expect(everyArgument).not.toContain(Buffer.from(VALUE).toString('base64'));
    expect(Object.keys(fake.items())).toEqual(['runner-next:my-mac\u0000FIGMA_API_KEY']);
  });

  it.skipIf(process.platform === 'win32')('replaces a value, says null for a name it does not have, and keeps each runner\'s secrets apart', async () => {
    const fake = fakeSecurity();
    const store = new KeychainSecretStore('my-mac', fake.run);
    expect(await store.get('FIGMA_API_KEY')).toBeNull();
    await store.set('FIGMA_API_KEY', 'one');
    await store.set('FIGMA_API_KEY', 'two');
    expect(await store.get('FIGMA_API_KEY')).toBe('two');
    expect(await new KeychainSecretStore('other', fake.run).get('FIGMA_API_KEY')).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('lists its names and deletes one; deleting a name it does not have is not an error', async () => {
    const fake = fakeSecurity();
    const store = new KeychainSecretStore('my-mac', fake.run);
    await store.set('FIGMA_API_KEY', 'a');
    await store.set('AZURE_PAT', 'b');
    await new KeychainSecretStore('other', fake.run).set('ELSEWHERE', 'c');
    expect(await store.names()).toEqual(['AZURE_PAT', 'FIGMA_API_KEY']);
    await store.delete('FIGMA_API_KEY');
    await store.delete('FIGMA_API_KEY');
    expect(await store.names()).toEqual(['AZURE_PAT']);
    expect(await store.get('FIGMA_API_KEY')).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('a value the keychain did not keep whole is removed and the set fails, without the value in the error', async () => {
    const fake = fakeSecurity();
    writeFileSync(join(fake.dir, 'limit'), '10');
    const store = new KeychainSecretStore('my-mac', fake.run);
    const error = await store.set('FIGMA_API_KEY', VALUE).then(() => null, e => e as Error);
    expect(error?.message).toMatch(/did not keep/);
    expect(error?.message).not.toContain('figd');
    expect(await store.get('FIGMA_API_KEY')).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('a security command that ends before it reads its input gives its exit code, and does not end the process', async () => {
    // More than a pipe holds, so the write is still going when the command ends.
    expect(await spawnSecurity('/usr/bin/false')(['-i'], 'x'.repeat(1_000_000))).toEqual({ code: 1, stdout: '' });
  });

  it('refuses a runner name it cannot write on a command line', async () => {
    const fake = fakeSecurity();
    await expect(new KeychainSecretStore('my "mac"', fake.run).set('A', 'b')).rejects.toThrow(/runner's name/);
    expect(existsSync(join(fake.dir, 'argv.log'))).toBe(false);
  });
});

describe('the file store', () => {
  it('keeps values in <dataDir>/secrets.json with mode 0600, replacing the file whole', async () => {
    const dataDir = join(tempDir('rn-secrets-'), 'data');
    const store = new FileSecretStore(dataDir);
    expect(await store.names()).toEqual([]);
    expect(await store.get('A')).toBeNull();
    await store.set('FIGMA_API_KEY', VALUE);
    await store.set('AZURE_PAT', 'b');
    const file = join(dataDir, 'secrets.json');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await store.get('FIGMA_API_KEY')).toBe(VALUE);
    expect(await store.names()).toEqual(['AZURE_PAT', 'FIGMA_API_KEY']);
    const before = statSync(file).ino;
    await store.set('AZURE_PAT', 'c');
    if (process.platform !== 'win32') expect(statSync(file).ino).not.toBe(before);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dataDir)).toEqual(['secrets.json']);
    await store.delete('AZURE_PAT');
    await store.delete('AZURE_PAT');
    expect(await store.names()).toEqual(['FIGMA_API_KEY']);
    expect(await new FileSecretStore(dataDir).get('FIGMA_API_KEY')).toBe(VALUE);
  });
});

describe('createSecretStore', () => {
  it('is the keychain on macOS and the file elsewhere', () => {
    const fake = async () => ({ code: 0, stdout: '' });
    expect(createSecretStore({ platform: 'darwin', dataDir: '/data', runnerName: 'mac', security: fake })).toBeInstanceOf(KeychainSecretStore);
    expect(createSecretStore({ platform: 'linux', dataDir: '/data', runnerName: 'box', security: fake })).toBeInstanceOf(FileSecretStore);
  });
});

describe('added servers read their values from the store', () => {
  const figma = parseMcpServer('figma', { transport: 'stdio', command: 'figma-mcp', env: ['FIGMA_API_KEY'], phases: ['analysis'], providers: ['claude'], enabled: true });
  const docs = parseMcpServer('docs', { transport: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer ${DOCS_TOKEN}' }, env: ['DOCS_TOKEN'], phases: ['analysis'], providers: ['claude'], enabled: true });
  const stored = async (values: Record<string, string>) => {
    const store = new FileSecretStore(tempDir('rn-secrets-'));
    for (const [k, v] of Object.entries(values)) await store.set(k, v);
    return store;
  };

  it('a saved secret wins over the environment; a name only the environment has still works', async () => {
    const secrets = await stored({ FIGMA_API_KEY: 'saved' });
    expect(await sessionMcpServers([figma, docs], 'analysis', 'claude', { env: { FIGMA_API_KEY: 'from-env', DOCS_TOKEN: 'env-docs' }, secrets, runner: 'my-mac' })).toEqual([
      { name: 'figma', command: 'figma-mcp', args: [], env: { FIGMA_API_KEY: 'saved' } },
      { name: 'docs', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer env-docs' } },
    ]);
  });

  it('a name neither has stops the phase, and the detail names the runner', async () => {
    const error = await sessionMcpServers([figma], 'analysis', 'claude', { env: {}, secrets: await stored({}), runner: 'my-mac' }).then(() => null, e => e);
    expect(error).toBeInstanceOf(McpEnvMissingError);
    expect(error.message).toBe('FIGMA_API_KEY (for figma) is not set on runner my-mac');
    const both = await sessionMcpServers([figma, docs], 'analysis', 'claude', { env: {}, secrets: await stored({}), runner: 'my-mac' }).then(() => null, e => e);
    expect(both.message).toBe('FIGMA_API_KEY (for figma), DOCS_TOKEN (for docs) are not set on runner my-mac');
  });

  it('the agent\'s own environment still gets none of the names', () => {
    expect(withoutMcpEnv({ FIGMA_API_KEY: 'x', PATH: '/bin' }, [figma])).toEqual({ PATH: '/bin' });
  });
});

describe('pending sets and deletes', () => {
  function setup(pending: PendingSecret[]) {
    const store = new FileSecretStore(tempDir('rn-secrets-'));
    const confirmed: Array<[string, Record<string, unknown>]> = [];
    const lines: string[] = [];
    const client = {
      pendingSecrets: async () => ({ secrets: pending, names: ['FIGMA_API_KEY', 'JIRA_TOKEN'] }),
      confirmSecret: async (name: string, body: Record<string, unknown>) => { confirmed.push([name, body]); },
    };
    return { store, confirmed, lines, client, log: (l: string) => { lines.push(l); } };
  }

  it('applies each to the store, confirms it, and hands back the names the added servers use', async () => {
    const t = setup([{ name: 'FIGMA_API_KEY', action: 'set', value: VALUE, revision: 3 }, { name: 'OLD_TOKEN', action: 'delete', revision: 2 }]);
    await t.store.set('OLD_TOKEN', 'old');
    expect(await applyPendingSecrets(t)).toEqual(['FIGMA_API_KEY', 'JIRA_TOKEN']);
    expect(await t.store.get('FIGMA_API_KEY')).toBe(VALUE);
    expect(await t.store.names()).toEqual(['FIGMA_API_KEY']);
    expect(t.confirmed).toEqual([['FIGMA_API_KEY', { outcome: 'stored', revision: 3 }], ['OLD_TOKEN', { outcome: 'deleted', revision: 2 }]]);
    expect(t.lines).toEqual(['secret FIGMA_API_KEY stored', 'secret OLD_TOKEN deleted']);
    expect(t.lines.join('\n')).not.toContain('figd');
  });

  it('a store that fails is reported as failed, with the value kept out of the detail and the log', async () => {
    const t = setup([{ name: 'FIGMA_API_KEY', action: 'set', value: VALUE, revision: 1 }]);
    t.store.set = async (_n, value) => { throw new Error(`cannot write ${value}`); };
    await applyPendingSecrets(t);
    expect(t.confirmed).toEqual([['FIGMA_API_KEY', { outcome: 'failed', revision: 1, detail: 'cannot write ***' }]]);
    expect(t.lines.join('\n')).not.toContain('figd');
  });
});

describe('connection secrets on the runner', () => {
  it('a value saved in Settings wins over the env file, and only for the connection names', async () => {
    const { withSavedSecrets } = await import('../src/secrets.js');
    const saved = new Map([['GITHUB_TOKEN', 'saved-gh'], ['PREVIEW_LOGIN_PASSWORD', 'saved-pw'], ['FIGMA_API_KEY', 'figma']]);
    const store = { get: async (n: string) => saved.get(n) ?? null, set: async () => {}, delete: async () => {}, names: async () => [...saved.keys()] };
    const env = await withSavedSecrets({ PATH: '/bin', GITHUB_TOKEN: 'env-gh', AZURE_DEVOPS_EXT_PAT: 'env-pat' }, store);
    expect(env).toEqual({ PATH: '/bin', GITHUB_TOKEN: 'saved-gh', AZURE_DEVOPS_EXT_PAT: 'env-pat', PREVIEW_LOGIN_PASSWORD: 'saved-pw' });
  });

  it('setup and checks get the saved code-host tokens, never the test logins', async () => {
    const { checkEnv } = await import('../src/secrets.js');
    const saved = new Map([['AZURE_DEVOPS_EXT_PAT', 'saved-pat'], ['PREVIEW_LOGIN_PASSWORD', 'saved-pw'], ['FIGMA_API_KEY', 'figma']]);
    const store = { get: async (n: string) => saved.get(n) ?? null, set: async () => {}, delete: async () => {}, names: async () => [...saved.keys()] };
    expect(await checkEnv(store)).toEqual({ AZURE_DEVOPS_EXT_PAT: 'saved-pat' });
  });
});
