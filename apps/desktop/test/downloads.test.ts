import { normalize } from 'node:path';
import { describe, it, expect } from 'vitest';
import { freePath, partPath, safeName } from '../src/downloads.js';

describe('where a download is saved (plan 53)', () => {
  it.runIf(process.platform === 'win32')('uses safe Windows names, even for devices and alternate streams', () => {
    expect(safeName('dir/CON.txt')).toBe('_CON.txt');
    expect(safeName('nul. ')).toBe('_nul');
    expect(safeName('LPT1.csv')).toBe('_LPT1.csv');
    expect(safeName('x:y?*<>|. ')).toBe('x_y_____');
    expect(safeName('...  ')).toBe('download');
    expect(safeName(' . .hidden.txt')).toBe('hidden.txt');
  });
  it('keeps only the file\'s own name, and names a nameless one', () => {
    expect(safeName('Applications Report.xlsx')).toBe('Applications Report.xlsx');
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('a\\b\\report.csv')).toBe('report.csv');
    expect(safeName('.hidden')).toBe('hidden');
    expect(safeName('')).toBe('download');
    expect(safeName('..')).toBe('download');
  });

  it('a name already taken gets a number before its extension, as a browser does', () => {
    const taken = new Set([normalize('/d/report.xlsx'), normalize('/d/report (1).xlsx'), normalize('/d/notes')]);
    const has = (p: string) => taken.has(p);
    expect(freePath('/d', 'fresh.xlsx', has)).toBe(normalize('/d/fresh.xlsx'));
    expect(freePath('/d', 'report.xlsx', has)).toBe(normalize('/d/report (2).xlsx'));
    expect(freePath('/d', 'notes', has)).toBe(normalize('/d/notes (1)'));
  });

  it('a download still being written counts as taken, under its hidden part name', () => {
    expect(partPath(normalize('/d/report.xlsx'))).toBe(normalize('/d/.report.xlsx.part'));
    expect(freePath('/d', 'report.xlsx', p => p === normalize('/d/.report.xlsx.part'))).toBe(normalize('/d/report (1).xlsx'));
  });
});
