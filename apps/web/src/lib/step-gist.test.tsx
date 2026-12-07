import { describe, it, expect } from 'vitest';
import { stepGist } from './step-gist';

describe('stepGist', () => {
  it('is the first real sentence of a prose step', () => {
    expect(stepGist('Wrap the From/To fields. Then the button row.')).toBe('Wrap the From/To fields.');
    expect(stepGist('In each file:\n1. Wrap the From/To fields and Search in one column under md.\n2. More')).toBe('Wrap the From/To fields and Search in one column under md.');
    expect(stepGist('- Add the `formClassName` prop.')).toBe('Add the `formClassName` prop.');
  });

  it('does not split inside code', () => {
    expect(stepGist('Add `nav.requests: "Credit Balance Requests"` to both locale files. Then the menu.'))
      .toBe('Add `nav.requests: "Credit Balance Requests"` to both locale files.');
  });

  it('is empty for a step written as a numbered to-do list, whose first item is not a summary', () => {
    expect(stepGist('1. Test first: `credit-balance-requests.api.spec.ts` (start with a node env).\n2. Add the endpoints.')).toBe('');
    expect(stepGist('1. Test first (node env). It covers:\n- `buildRejectPayload`')).toBe('');
  });

  it('is empty when nothing but a number or a lead-in is left', () => {
    expect(stepGist('1.')).toBe('');
    expect(stepGist('In each file: 1.')).toBe('');
    expect(stepGist('')).toBe('');
  });
});
