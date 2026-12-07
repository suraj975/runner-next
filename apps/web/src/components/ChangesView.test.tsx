// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ChangesView, parsePatch, type ChangeSet } from './ChangesView';

afterEach(cleanup);

const patch = '@@ -1,3 +1,4 @@\n one\n-two\n+TWO\n+three\n four\n';
const changes = (n: number): ChangeSet => ({
  base: 'aaaaaaaaaaaa', head: 'bbbbbbbbbbbb', additions: 2, deletions: 1, truncated: false,
  files: Array.from({ length: n }, (_, i) => ({ path: `src/f${i}.tsx`, status: 'modified' as const, additions: 2, deletions: 1, binary: false, patch, truncated: false })),
});

describe('ChangesView', () => {
  it('numbers the old and new lines from the hunk header', () => {
    expect(parsePatch(patch).map(l => [l.kind, l.old, l.new, l.text])).toEqual([
      ['hunk', null, null, '@@ -1,3 +1,4 @@'], ['ctx', 1, 1, 'one'], ['del', 2, null, 'two'], ['add', null, 2, 'TWO'], ['add', null, 3, 'three'], ['ctx', 3, 4, 'four'],
    ]);
  });

  it('lists files with counts, and opens a file\'s diff on click', () => {
    render(<ChangesView changes={changes(5)} currentHead="bbbbbbbbbbbb" />);
    expect(screen.getByText('5')).toBeTruthy();
    expect(screen.queryByText('TWO')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /src\/f2\.tsx/ }));
    expect(screen.getAllByText('TWO')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getAllByText('TWO')).toHaveLength(5);
  });

  it('links each file to the editor at its first changed line', () => {
    render(<ChangesView changes={changes(2)} currentHead="bbbbbbbbbbbb" openLink={(p, l) => `vscode://file/w/${p}:${l}`} />);
    expect(screen.getAllByRole('link', { name: 'open' }).map(a => a.getAttribute('href'))).toEqual(['vscode://file/w/src/f0.tsx:2', 'vscode://file/w/src/f1.tsx:2']);
  });

  it('says when the shown change is older than the job\'s current commit', () => {
    render(<ChangesView changes={changes(1)} currentHead="cccccccc" />);
    expect(screen.getByText(/earlier verification/)).toBeTruthy();
    expect(screen.getByText('TWO')).toBeTruthy();
  });
});

describe('ChangesView opened on one file', () => {
  it('opens the file the plan pointed at and scrolls to it', () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.getAttribute('data-path') ?? ''); };
    const set = changes(5);
    const target = set.files[3]!.path;
    render(<ChangesView changes={set} currentHead={set.head} focus={{ path: target, at: 1 }} />);
    expect(screen.getAllByRole('button', { expanded: true }).map(b => b.textContent)).toEqual([expect.stringContaining(target)]);
    expect(scrolled).toEqual([target]);
  });
});
