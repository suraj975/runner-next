import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';

const run = promisify(execFile);

export async function portHolder(port: number): Promise<string> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'another process';
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const options = { windowsHide: true, timeout: 4000, maxBuffer: 8 * 1024 * 1024 };
  let pid: string | undefined;
  try {
    const { stdout } = await run(join(system, 'netstat.exe'), ['-ano', '-p', 'tcp'], options);
    for (const line of stdout.split('\n')) {
      const [protocol, local, remote, , id] = line.trim().split(/\s+/);
      if (protocol === 'TCP' && local?.endsWith(':' + port) && remote?.endsWith(':0') && id && /^\d+$/.test(id)) {
        pid = id;
        break;
      }
    }
    if (!pid) return 'another process';
    const list = await run(join(system, 'tasklist.exe'), ['/fi', 'PID eq ' + pid, '/fo', 'csv', '/nh'], options);
    const name = /^"([^"]+)\.exe",/i.exec(list.stdout.trim())?.[1];
    if (name) return 'pid ' + pid + ' (' + name + ')';
  } catch { /* A protected or exiting process may have no visible name. */ }
  return pid ? 'pid ' + pid : 'another process';
}
