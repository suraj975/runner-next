import { posix, win32 } from 'node:path';

/** What finding Node looks at; the app gives the real machine, a test a made-up one. */
export interface NodeProbe {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
  /** The Node that last ran Runner Next, from running.json. */
  preferred: string | null;
  list(dir: string): string[];
  /** `node --version` of a file; null when it is missing or does not run. */
  version(file: string): string | null;
  /** Whether this Node loads Runner Next's native modules, which are built for the Node that installed them. */
  loads?(file: string): boolean;
}

const major = (version: string | null) => Number(/^v(\d+)/.exec(version ?? '')?.[1] ?? 0);

const newestFirst = (a: string, b: string) => {
  const [x, y] = [a, b].map(v => v.replace(/^v/, '').split('.').map(Number));
  return (y![0]! - x![0]!) || (y![1]! - x![1]!) || (y![2]! - x![2]!);
};

/** nvm's versions, the newest 22 first: the modules were most likely built with it, and a newer major may not load them. */
function nvmVersions(names: string[]): string[] {
  const versions = names.filter(n => /^v\d+\.\d+\.\d+$/.test(n)).sort(newestFirst);
  return [...versions.filter(v => major(v) === 22), ...versions.filter(v => major(v) > 22)];
}

/**
 * The Node to run Runner Next with: the one that last ran it, the PATH, nvm, then the usual install folders; among
 * those, the first that loads the installed native modules. An app opened from the Dock or the Start menu does not
 * get the shell's PATH, so the PATH alone is not enough.
 */
export function findNode22(p: NodeProbe): string | null {
  const windows = p.platform === 'win32';
  const path = windows ? win32 : posix;
  const exe = windows ? 'node.exe' : 'node';
  const onPath = (p.env.PATH ?? p.env.Path ?? '').split(path.delimiter)
    .map(dir => windows ? dir.trim().replace(/^"|"$/g, '') : dir).filter(Boolean).map(dir => path.join(dir, exe));
  const nvm = windows
    ? [...(p.env.NVM_HOME ? nvmVersions(p.list(p.env.NVM_HOME)).map(v => path.join(p.env.NVM_HOME!, v, exe)) : []), ...(p.env.NVM_SYMLINK ? [path.join(p.env.NVM_SYMLINK, exe)] : [])]
    : (dir => nvmVersions(p.list(dir)).map(v => path.join(dir, v, 'bin', exe)))(path.join(p.env.NVM_DIR ?? path.join(p.home, '.nvm'), 'versions', 'node'));
  const usual = windows
    ? [path.join(p.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs', exe)]
    : ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node', path.join(p.home, '.volta', 'bin', 'node')];
  if (windows) {
    const local = p.env.LOCALAPPDATA ?? path.join(p.home, 'AppData', 'Local');
    const fnm = path.join(p.env.FNM_DIR ?? path.join(p.env.APPDATA ?? path.join(p.home, 'AppData', 'Roaming'), 'fnm'), 'node-versions');
    usual.push(path.join(p.env.VOLTA_HOME ?? path.join(local, 'Volta'), 'bin', exe),
      ...nvmVersions(p.list(fnm)).map(v => path.join(fnm, v, 'installation', exe)));
  }
  const newEnough = [...new Set([...(p.preferred ? [p.preferred] : []), ...onPath, ...nvm, ...usual])].filter(file => major(p.version(file)) >= 22);
  if (windows && p.loads) return newEnough.find(p.loads) ?? null;
  return newEnough.find(file => p.loads?.(file)) ?? newEnough[0] ?? null;
}

/** The markers the app asks the login shell to print its PATH between, so a greeting or a prompt around it does not matter. */
export const PATH_MARKER = '__RN_PATH__';

/** `printenv` and not "$PATH": fish keeps its PATH as a list and would join it with spaces. */
export const SHELL_PATH_COMMAND = `printf ${PATH_MARKER}; printenv PATH; printf ${PATH_MARKER}`;

export function pathFromShell(output: string): string | null {
  return new RegExp(`${PATH_MARKER}(.+?)${PATH_MARKER}`, 's').exec(output)?.[1]?.trim() || null;
}
