import { describe, it, expect } from 'vitest';
import { splitTask } from './task-text';

describe('the ticket at the start of what is typed on New job (plan 74)', () => {
  it('a key or a link at the start is the ticket and the rest is the note', () => {
    expect(splitTask('DEMO-16 the export leaves out a column', true)).toEqual({ ticket: 'DEMO-16', note: 'the export leaves out a column' });
    expect(splitTask('  https://acme.test/browse/DEMO-16\nIt should match the grid.', true)).toEqual({ ticket: 'https://acme.test/browse/DEMO-16', note: 'It should match the grid.' });
    expect(splitTask('DEMO-16: match the grid', true)).toEqual({ ticket: 'DEMO-16', note: 'match the grid' });
    expect(splitTask('acme/shop#12', true)).toEqual({ ticket: 'acme/shop#12', note: '' });
  });

  it('anything else is the task itself, also when a ticket is named later in it', () => {
    expect(splitTask('Fix what DEMO-16 left', true)).toEqual({ ticket: null, note: 'Fix what DEMO-16 left' });
    expect(splitTask('', true)).toEqual({ ticket: null, note: '' });
  });

  it('with no ticket tool connected a key is only text; a link still says which tool to connect', () => {
    expect(splitTask('DEMO-16 match the grid', false)).toEqual({ ticket: null, note: 'DEMO-16 match the grid' });
    expect(splitTask('https://app.asana.com/0/1/2 match', false).ticket).toBe('https://app.asana.com/0/1/2');
  });
});
