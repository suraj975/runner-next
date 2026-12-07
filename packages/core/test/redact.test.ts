import { describe, it, expect } from 'vitest';
import { redact } from '../src/index.js';

describe('redact', () => {
  it('redacts by key name', () => {
    expect(redact({ adoPat: 'abc' })).toEqual({ adoPat: '[redacted]' });
    expect(redact({ nested: { apiKey: 'k', Authorization: 'x', clientSecret: 's', password: 'p' } })).toEqual({
      nested: { apiKey: '[redacted]', Authorization: '[redacted]', clientSecret: '[redacted]', password: '[redacted]' },
    });
  });

  it('keeps numeric token counts', () => {
    expect(redact({ inputTokens: 12, outputTokens: 3 })).toEqual({ inputTokens: 12, outputTokens: 3 });
  });

  it('redacts bearer tokens and URL credentials inside strings', () => {
    const out = redact({
      output: 'curl -H "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123" https://bob:hunter2@dev.azure.com/org/repo',
      list: ['key sk-ant-abcdefghijklmnopqrstuvwxyz', `ghp_${'a'.repeat(36)} here`], // public-ok
    });
    expect(out.output).not.toContain('abcdefghijklmnopqrstuvwxyz0123');
    expect(out.output).not.toContain('hunter2');
    expect(out.output).toContain('dev.azure.com/org/repo');
    expect(out.list[0]).toBe('key [redacted]');
    expect(out.list[1]).toBe('[redacted] here');
  });

  it('leaves ordinary text and commit hashes unchanged', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    expect(redact({ msg: `built at ${sha} in 3s`, n: 4, ok: true, none: null })).toEqual({ msg: `built at ${sha} in 3s`, n: 4, ok: true, none: null });
  });

  it('does not mutate its input', () => {
    const input = { token: 'abc', inner: { text: 'Bearer abcdefghijklmnopqrstuvwxyz' } };
    const copy = structuredClone(input);
    redact(input);
    expect(input).toEqual(copy);
  });
});
