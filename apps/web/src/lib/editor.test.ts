import { describe, it, expect } from 'vitest';
import { editorLink } from './editor';

describe('editorLink', () => {
  it('opens a folder, or a file at a line, in the chosen editor', () => {
    expect(editorLink('vscode', '/Users/me/.runner-next/jobs/j1/worktree')).toBe('vscode://file/Users/me/.runner-next/jobs/j1/worktree');
    expect(editorLink('cursor', '/w/apps/admin/[locale]/page.tsx', 12)).toBe('cursor://file/w/apps/admin/%5Blocale%5D/page.tsx:12');
  });
});
