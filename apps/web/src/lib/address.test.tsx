import { describe, it, expect } from 'vitest';
import { oneAddress } from './address';

describe('one board address', () => {
  it('moves localhost to 127.0.0.1, keeping the port, path and hash', () => {
    expect(oneAddress('http://localhost:5173/#/jobs/abc?x=1')).toBe('http://127.0.0.1:5173/#/jobs/abc?x=1');
    expect(oneAddress('http://localhost:5173/')).toBe('http://127.0.0.1:5173/');
  });

  it('leaves 127.0.0.1 and every other host alone', () => {
    expect(oneAddress('http://127.0.0.1:5173/#/')).toBeNull();
    expect(oneAddress('https://mac.tail1234.ts.net:5173/#/')).toBeNull();
    expect(oneAddress('http://localhost.example.com:5173/')).toBeNull();
  });
});
