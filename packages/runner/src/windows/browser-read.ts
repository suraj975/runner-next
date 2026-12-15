import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export function canRead(dirs: string[], file: string): boolean {
  if (!isAbsolute(file) || !/^[a-z]:[\\/]/i.test(file) || file.slice(2).includes(':')) return false;
  try {
    const target = realpathSync.native(file);
    return dirs.some(dir => {
      try {
        const rel = relative(realpathSync.native(dir), target);
        return !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
      } catch { return false; }
    });
  } catch { return false; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const dirs = JSON.parse(Buffer.from(process.argv[2]!, 'base64url').toString('utf8')) as string[];
  const request = JSON.parse(readFileSync(0, 'utf8'));
  const allowed = request.tool_name === 'Read' && canRead(dirs, request.tool_input?.file_path ?? '');
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: allowed ? 'allow' : 'deny',
    permissionDecisionReason: allowed ? 'Browser evidence' : 'outside_browser_evidence',
  } }));
}
