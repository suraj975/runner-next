import { describe, it, expect } from 'vitest';
import { adfToMarkdown } from '../src/jira/adf.js';

const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });

describe('adfToMarkdown', () => {
  it('renders paragraphs, headings and inline marks', () => {
    expect(adfToMarkdown(doc(
      { type: 'heading', attrs: { level: 2 }, content: [t('Goal')] },
      p(t('Make it '), t('fast', [{ type: 'strong' }]), t(' and '), t('safe', [{ type: 'em' }]), t('. Call '), t('sum()', [{ type: 'code' }]), t('. See '), t('docs', [{ type: 'link', attrs: { href: 'https://x.test/d' } }]), t('.')),
    ))).toBe('## Goal\n\nMake it **fast** and *safe*. Call `sum()`. See [docs](https://x.test/d).');
  });

  it('renders nested bullet and ordered lists', () => {
    const li = (...c: unknown[]) => ({ type: 'listItem', content: c });
    expect(adfToMarkdown(doc({
      type: 'bulletList', content: [
        li(p(t('one'))),
        li(p(t('two')), { type: 'orderedList', content: [li(p(t('a'))), li(p(t('b')))] }),
      ],
    }))).toBe('- one\n- two\n  1. a\n  2. b');
  });

  it('renders code blocks with their language, hard breaks, rules and quotes', () => {
    expect(adfToMarkdown(doc(
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('const a = 1;\nconst b = 2;')] },
      p(t('line one'), { type: 'hardBreak' }, t('line two')),
      { type: 'rule' },
      { type: 'blockquote', content: [p(t('quoted'))] },
    ))).toBe('```ts\nconst a = 1;\nconst b = 2;\n```\n\nline one\nline two\n\n---\n\n> quoted');
  });

  it('renders tables, mentions, inline cards, emoji and status lozenges', () => {
    const cell = (type: string, text: string) => ({ type, content: [p(t(text))] });
    expect(adfToMarkdown(doc(
      { type: 'table', content: [
        { type: 'tableRow', content: [cell('tableHeader', 'Field'), cell('tableHeader', 'Rule')] },
        { type: 'tableRow', content: [cell('tableCell', 'email'), cell('tableCell', 'required | unique')] },
      ] },
      p({ type: 'mention', attrs: { text: '@Sam' } }, t(' see '), { type: 'inlineCard', attrs: { url: 'https://jira.test/browse/A-2' } }, t(' '), { type: 'emoji', attrs: { shortName: ':tick:', text: '✅' } }, t(' '), { type: 'status', attrs: { text: 'BLOCKED' } }),
    ))).toBe('| Field | Rule |\n| --- | --- |\n| email | required \\| unique |\n\n@Sam see https://jira.test/browse/A-2 ✅ [BLOCKED]');
  });

  it('keeps the text of unknown nodes, passes plain strings through, and returns empty for nothing', () => {
    expect(adfToMarkdown(doc({ type: 'panel', attrs: { panelType: 'info' }, content: [p(t('Heads up'))] }, { type: 'someFutureNode', content: [t('kept')] }))).toBe('> Heads up\n\nkept');
    expect(adfToMarkdown('already plain text')).toBe('already plain text');
    expect(adfToMarkdown(null)).toBe('');
    expect(adfToMarkdown(undefined)).toBe('');
  });

  it('names inline images and files, mapped to the downloaded file name when one is given', () => {
    const media = (alt?: string) => ({ type: 'media', attrs: { type: 'file', id: 'uuid-1', collection: '', ...(alt ? { alt } : {}) } });
    const value = doc(
      p(t('Before:')),
      { type: 'mediaSingle', attrs: { layout: 'center' }, content: [media('screen shot.png')] },
      { type: 'mediaGroup', content: [media('flow.png'), media('notes.md'), media()] },
    );
    expect(adfToMarkdown(value)).toBe('Before:\n\n[image: screen shot.png]\n\n[image: flow.png] [file: notes.md] [attached file]');
    expect(adfToMarkdown(value, f => f === 'flow.png' ? 'ABC-8-flow.png' : f.replace(/ /g, '_'))).toBe('Before:\n\n[image: screen_shot.png]\n\n[image: ABC-8-flow.png] [file: notes.md] [attached file]');
  });

  // Jira gives a file dropped into a comment no name. Written as "[image]", a contract in Markdown sent an agent looking for a picture it was never given.
  it('a file in a comment that Jira does not name is an attached file, not an image', () => {
    const value = doc(p(t('See this:')), p({ type: 'mediaInline', attrs: { id: 'uuid-2', collection: '', type: 'file' } }));
    expect(adfToMarkdown(value)).toBe('See this:\n\n[attached file]');
  });
});
