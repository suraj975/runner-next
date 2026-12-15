import { describe, it, expect } from 'vitest';
import { normalizeTicketKey } from '../src/index.js';

describe('normalizeTicketKey', () => {
  it('upper-cases a key of letters, a dash and digits, whatever case it was typed in', () => {
    expect(normalizeTicketKey('abc-123')).toBe('ABC-123');
    expect(normalizeTicketKey('aBc2-7')).toBe('ABC2-7');
    expect(normalizeTicketKey('  abc-123 ')).toBe('ABC-123');
    expect(normalizeTicketKey('ABC-123')).toBe('ABC-123');
  });

  it('keeps any other key as typed', () => {
    expect(normalizeTicketKey('fix-login-page')).toBe('fix-login-page');
    expect(normalizeTicketKey('123-abc')).toBe('123-abc');
    expect(normalizeTicketKey('my task')).toBe('my task');
  });
});
