const SECRET_KEY = /token|secret|password|authorization|api[-_]?key|pat$/i;
const PATTERNS: Array<[RegExp, string]> = [
  [/sk-[A-Za-z0-9_-]{20,}/g, '[redacted]'],
  [/ghp_[A-Za-z0-9]{36}/g, '[redacted]'],
  [/Bearer [A-Za-z0-9._-]{20,}/g, 'Bearer [redacted]'],
  [/(https?:\/\/)[^\s/:@]+:[^\s/@]+@/g, '$1[redacted]@'],
];

export const REDACTED = '[redacted]';

function redactString(s: string): string {
  let out = s;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

function walk(value: unknown): unknown {
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map(walk);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      // Only string values are secrets; numeric fields such as inputTokens share the key pattern.
      out[k] = SECRET_KEY.test(k) && typeof v === 'string' ? REDACTED : walk(v);
    }
    return out;
  }
  return value;
}

export function redact<T>(value: T): T {
  return walk(value) as T;
}
