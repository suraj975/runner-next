// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { Markdown } from './Markdown';

afterEach(cleanup);

const TABLE = [
  'The texts are in `common.json`.',
  '',
  '| Situation | What the user sees | Matches the contract |',
  '|---|---|---|',
  '| Search fails with errorCode "500" | Toast: "Failed to load data." | Yes |',
  '| Reject returns 403 | Pop-up closes, **no message** | No |',
  '',
  'After the table.',
].join('\n');

describe('Markdown tables', () => {
  it('renders a pipe table with a header row and body rows, inline formatting kept', () => {
    render(<Markdown text={TABLE} />);
    const table = screen.getByRole('table');
    const headers = within(table).getAllByRole('columnheader').map(h => h.textContent);
    expect(headers).toEqual(['Situation', 'What the user sees', 'Matches the contract']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[1]!).getAllByRole('cell').map(c => c.textContent)).toEqual(['Reject returns 403', 'Pop-up closes, no message', 'No']);
    expect(within(rows[1]!).getByText('no message').tagName).toBe('STRONG');
    expect(screen.getByText('After the table.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('|---');
  });

  it('keeps an escaped pipe inside a cell and accepts aligned separators', () => {
    render(<Markdown text={'| a | b |\n|:--|--:|\n| x \\| y | z |'} />);
    expect(screen.getAllByRole('cell').map(c => c.textContent)).toEqual(['x | y', 'z']);
  });

  it('leaves a line with pipes but no separator row as text', () => {
    render(<Markdown text={'a | b | c'} />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('a | b | c')).toBeTruthy();
  });
});

describe('Markdown as agents write it', () => {
  it('keeps numbering across blank lines between items', () => {
    const { container } = render(<Markdown text={'1. first\n\n2. second\n\n3. third\n\nAfter.\n\n4. fourth'} />);
    const lists = [...container.querySelectorAll('ol')];
    expect(lists.map(l => [...l.children].map(li => li.textContent))).toEqual([['first', 'second', 'third'], ['fourth']]);
    expect(lists[1]!.getAttribute('start')).toBe('4');
  });

  it('nests indented bullets under a numbered item, with text and code indented under it', () => {
    const text = '1. **Log tab** cut off:\n   - drop the ref\n   - render the grid\n2. Run:\n   ```bash\n   npm test\n   ```';
    const { container } = render(<Markdown text={text} />);
    const top = container.querySelector('ol')!;
    expect(top.children).toHaveLength(2);
    const first = top.children[0]!;
    expect([...first.querySelectorAll('ul > li')].map(li => li.textContent)).toEqual(['drop the ref', 'render the grid']);
    expect(top.children[1]!.querySelector('pre')!.textContent).toBe('npm test');
  });

  it('labels a code block with its language and copies it', async () => {
    const writes: string[] = [];
    Object.assign(navigator, { clipboard: { writeText: async (s: string) => { writes.push(s); } } });
    render(<Markdown text={'```ts\nconst a = 1;\n```'} />);
    expect(screen.getByText('ts')).toBeTruthy();
    screen.getByRole('button', { name: 'Copy' }).click();
    await Promise.resolve();
    expect(writes).toEqual(['const a = 1;']);
  });

  it('reads a ~~~ fence and keeps what is inside as written', () => {
    render(<Markdown text={'~~~\n**not bold** <b>x</b>\n~~~'} />);
    expect(screen.getByText('**not bold** <b>x</b>').tagName).toBe('CODE');
  });

  it('renders italics and strikethrough, but not underscores inside a name', () => {
    render(<Markdown text={'an *important* and _quiet_ note, ~~old~~, in snake_case_name'} />);
    expect(screen.getByText('important').tagName).toBe('EM');
    expect(screen.getByText('quiet').tagName).toBe('EM');
    expect(screen.getByText('old').tagName).toBe('DEL');
    expect(document.body.textContent).toContain('snake_case_name');
  });

  it('links a bare https URL, but not trailing punctuation', () => {
    render(<Markdown text={'See https://example.com/a?b=1. Then go.'} />);
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://example.com/a?b=1');
  });

  it('renders a block quote, a rule, a task list and headings by level', () => {
    const { container } = render(<Markdown text={'# Big\n### Small\n> quoted\n\n---\n- [x] done\n- [ ] open'} />);
    expect(screen.getByText('quoted').closest('blockquote')).toBeTruthy();
    expect(container.querySelector('hr')).toBeTruthy();
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map(b => b.checked)).toEqual([true, false]);
    expect(boxes.every(b => b.disabled)).toBe(true);
    expect(screen.getByText('Big').tagName).toBe('H3');
    expect(screen.getByText('Small').tagName).toBe('H5');
  });

  it('aligns table columns as the separator row says', () => {
    render(<Markdown text={'| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |'} />);
    expect(screen.getAllByRole('cell').map(c => (c as HTMLElement).style.textAlign)).toEqual(['left', 'center', 'right']);
  });

  it('never renders HTML from the text', () => {
    const { container } = render(<Markdown text={'<img src=x onerror=alert(1)> <script>alert(1)</script>'} />);
    expect(container.querySelector('img, script')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});
