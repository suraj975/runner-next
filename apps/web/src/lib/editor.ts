export type Editor = 'vscode' | 'cursor';
export const EDITORS: Record<Editor, { label: string; scheme: string }> = {
  vscode: { label: 'VS Code', scheme: 'vscode' },
  cursor: { label: 'Cursor', scheme: 'cursor' },
};

const KEY = 'runner-next.editor';

export function loadEditor(): Editor {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'cursor' ? 'cursor' : 'vscode';
  } catch {
    return 'vscode';
  }
}

export function saveEditor(e: Editor): void {
  try { localStorage.setItem(KEY, e); } catch { /* the choice is a convenience */ }
}

/** A link the editor installed on this machine opens: a folder, or a file at a line. */
export function editorLink(editor: Editor, path: string, line?: number): string {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `${EDITORS[editor].scheme}://file${encoded.startsWith('/') ? '' : '/'}${encoded}${line ? `:${line}` : ''}`;
}
