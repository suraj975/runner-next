import { describe, it, expect } from 'vitest';
import { freePath, partPath, safeName } from '../src/downloads.js';

describe('where a download is saved (plan 53)', () => {
  it('keeps only the file\'s own name, and names a nameless one', () => {
    expect(safeName('Applications Report.xlsx')).toBe('Applications Report.xlsx');
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('a\\b\\report.csv')).toBe('report.csv');
    expect(safeName('.hidden')).toBe('hidden');
    expect(safeName('')).toBe('download');
    expect(safeName('..')).toBe('download');
  });

  it('a name already taken gets a number before its extension, as a browser does', () => {
    const taken = new Set(['/d/report.xlsx', '/d/report (1).xlsx', '/d/notes']);
    const has = (p: string) => taken.has(p);
    expect(freePath('/d', 'fresh.xlsx', has)).toBe('/d/fresh.xlsx');
    expect(freePath('/d', 'report.xlsx', has)).toBe('/d/report (2).xlsx');
    expect(freePath('/d', 'notes', has)).toBe('/d/notes (1)');
  });

  it('a download still being written counts as taken, under its hidden part name', () => {
    expect(partPath('/d/report.xlsx')).toBe('/d/.report.xlsx.part');
    expect(freePath('/d', 'report.xlsx', p => p === '/d/.report.xlsx.part')).toBe('/d/report (1).xlsx');
  });
});
