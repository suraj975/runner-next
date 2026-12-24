import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Named values kept on one machine, outside any database (plan 23). A runner keeps what its added MCP servers need;
 * the control plane keeps each user's chat webhook address (plan 27).
 */
export interface SecretStore {
  names(): Promise<string[]>;
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

/** Runs the macOS `security` command with these arguments and this standard input. */
export type SecurityCommand = (args: string[], stdin?: string) => Promise<{ code: number; stdout: string }>;

export function spawnSecurity(bin = '/usr/bin/security'): SecurityCommand {
  return (args, stdin) => new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    let stdout = '';
    p.stdout.setEncoding('utf8').on('data', (t: string) => { stdout += t; });
    p.on('error', reject);
    p.on('close', code => resolve({ code: code ?? 1, stdout }));
    // The command may end before it reads its input (EPIPE). Its exit code says what happened; uncaught, this would end the process.
    p.stdin.on('error', () => {});
    p.stdin.end(stdin ?? '');
  });
}

const NOT_FOUND = 44;

/**
 * The login keychain: service `runner-next:<runner name>`, account = the secret's name. A value is stored as base64,
 * so a command line never has to quote it and reading it back never returns hex.
 */
export class KeychainSecretStore implements SecretStore {
  private readonly service: string;

  constructor(runnerName: string, private readonly security: SecurityCommand) {
    this.service = `runner-next:${runnerName}`;
  }

  private async run(command: string, name: string, extra: string[] = []): Promise<string | null> {
    const r = await this.security([command, '-s', this.service, '-a', name, ...extra]);
    if (r.code === NOT_FOUND) return null;
    if (r.code !== 0) throw new Error(`security ${command} exited with ${r.code}`);
    return r.stdout;
  }

  async names(): Promise<string[]> {
    const r = await this.security(['dump-keychain']);
    if (r.code !== 0) throw new Error(`security dump-keychain exited with ${r.code}`);
    const attribute = (item: string, key: string) => new RegExp(`^\\s*"${key}"<blob>="(.*)"$`, 'm').exec(item)?.[1];
    return r.stdout.split(/^keychain: /m)
      .filter(item => attribute(item, 'svce') === this.service)
      .flatMap(item => attribute(item, 'acct') ?? [])
      .sort();
  }

  async get(name: string): Promise<string | null> {
    const out = await this.run('find-generic-password', name, ['-w']);
    return out === null ? null : Buffer.from(out.trim(), 'base64').toString('utf8');
  }

  async set(name: string, value: string): Promise<void> {
    if (/["\\\r\n]/.test(this.service)) throw new Error('the runner\'s name has a quote, a backslash or a line break, which the keychain store cannot write');
    // Through `security -i` the value arrives on standard input; as an argument it would show in the process list.
    await this.security(['-i'], `add-generic-password -U -s "${this.service}" -a ${name} -w ${Buffer.from(value, 'utf8').toString('base64')}\n`);
    // `security -i` does not say whether a line worked, and may cut a long one.
    if (await this.get(name) !== value) {
      await this.delete(name);
      throw new Error('the keychain did not keep the value; it may be locked, or the value too long for it');
    }
  }

  async delete(name: string): Promise<void> {
    await this.run('delete-generic-password', name);
  }
}

/** One file, `<dataDir>/secrets.json`, readable only by the runner's user. */
export class FileSecretStore implements SecretStore {
  private readonly path: string;

  constructor(private readonly dataDir: string) {
    this.path = join(dataDir, 'secrets.json');
  }

  private read(): Record<string, string> {
    try {
      return JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, string>;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw e;
    }
  }

  private write(all: Record<string, string>): void {
    mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all), { mode: 0o600, flag: 'w' });
    renameSync(tmp, this.path);
  }

  async names(): Promise<string[]> {
    return Object.keys(this.read()).sort();
  }

  async get(name: string): Promise<string | null> {
    return this.read()[name] ?? null;
  }

  async set(name: string, value: string): Promise<void> {
    this.write({ ...this.read(), [name]: value });
  }

  async delete(name: string): Promise<void> {
    const { [name]: _gone, ...rest } = this.read();
    this.write(rest);
  }
}

export function createSecretStore(o: { platform: NodeJS.Platform; dataDir: string; runnerName: string; security?: SecurityCommand }): SecretStore {
  return o.platform === 'darwin' ? new KeychainSecretStore(o.runnerName, o.security ?? spawnSecurity()) : new FileSecretStore(o.dataDir);
}
