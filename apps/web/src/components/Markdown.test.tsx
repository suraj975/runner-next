// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { Markdown } from './Markdown';
import { LinksContext } from '../lib/links';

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

describe('Markdown links to what it names', () => {
  const links = { jira: 'https://acme.atlassian.net', projects: ['EST'], code: { provider: 'azure-devops' as const, web: 'https://dev.azure.com/acme/Refunds/_git/admin' }, branch: null };
  const at = (text: string) => render(<LinksContext.Provider value={links}><Markdown text={text} /></LinksContext.Provider>);

  it('links ticket keys and pull requests in text, lists and tables, opening in a new tab', () => {
    at('This is **EST-3811**, in PR !482.\n\n- also EST-3790\n\n| t |\n|---|\n| EST-1 |');
    const a = screen.getByRole('link', { name: 'EST-3811' });
    expect(a.getAttribute('href')).toBe('https://acme.atlassian.net/browse/EST-3811');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(screen.getByRole('link', { name: '!482' }).getAttribute('href')).toBe('https://dev.azure.com/acme/Refunds/_git/admin/pullrequest/482');
    expect(screen.getByRole('link', { name: 'EST-3790' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'EST-1' })).toBeTruthy();
  });

  it('links a commit or a key written as code, and leaves other code alone', () => {
    at('Commit `53f928f` for `EST-3811` in `RefundTable.tsx`.');
    expect(screen.getByRole('link', { name: '53f928f' }).getAttribute('href')).toBe('https://dev.azure.com/acme/Refunds/_git/admin/commit/53f928f');
    expect(screen.getByRole('link', { name: 'EST-3811' })).toBeTruthy();
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it('links nothing without the addresses', () => {
    render(<Markdown text={'EST-3811 in PR !482, commit `53f928f`.'} />);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });
});

describe('more links in a reply (plan 51)', () => {
  const links = {
    jira: null, projects: [], code: null, branch: null, jobId: 'job-1', jobProjects: ['MANUAL'], files: ['src/sum.mjs'],
    rules: [{ name: 'Incidents', pattern: 'INC{number}', url: 'https://desk.example.com/incident/{number}' }],
  };
  const at = (text: string) => render(<LinksContext.Provider value={links}><Markdown text={text} /></LinksContext.Provider>);

  it('opens a rule\'s address in a new tab, and a job or a changed file here', () => {
    at('See INC42 and MANUAL-60; I changed `src/sum.mjs` and sum.mjs.\n\n```\nINC42 src/sum.mjs\n```');
    expect(screen.getByRole('link', { name: 'INC42' }).getAttribute('target')).toBe('_blank');
    expect(screen.getByRole('link', { name: 'MANUAL-60' }).getAttribute('href')).toBe('#/key/MANUAL-60');
    expect(screen.getByRole('link', { name: 'MANUAL-60' }).hasAttribute('target')).toBe(false);
    expect(screen.getByRole('link', { name: 'src/sum.mjs' }).getAttribute('href')).toBe('#/jobs/job-1?file=src%2Fsum.mjs');
    expect(screen.getByRole('link', { name: 'sum.mjs' }).hasAttribute('target')).toBe(false);
    expect(screen.getAllByRole('link')).toHaveLength(4);
  });
});
