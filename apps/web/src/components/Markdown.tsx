import { useState, type ReactNode } from 'react';

const INLINE = new RegExp([
  '`[^`]+`',
  '\\*\\*[^*]+\\*\\*',
  '\\[[^\\]]+\\]\\(https?:\\/\\/[^)\\s]+\\)',
  '~~[^~]+~~',
  '(?<![*\\w])\\*[^*\\s][^*]*\\*(?![*\\w])',
  '(?<![\\w])_[^_\\s][^_]*_(?![\\w])',
  'https?:\\/\\/[^\\s<>()]+',
].join('|'), 'g');

/** Inline code, bold, italics, strikethrough and links; everything else is text. React escapes it, so agent output cannot inject markup. */
function inline(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    let t = m[0];
    const k = m.index;
    if (t.startsWith('`')) out.push(<code key={k} className="rounded bg-ink-100 px-1 py-px font-mono text-[0.85em] text-ink-800 [overflow-wrap:anywhere]">{t.slice(1, -1)}</code>);
    else if (t.startsWith('**')) out.push(<strong key={k} className="font-semibold">{inline(t.slice(2, -2))}</strong>);
    else if (t.startsWith('~~')) out.push(<del key={k}>{inline(t.slice(2, -2))}</del>);
    else if (t.startsWith('*') || t.startsWith('_')) out.push(<em key={k}>{inline(t.slice(1, -1))}</em>);
    else if (t.startsWith('[')) {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t)!;
      out.push(<a key={k} href={href} target="_blank" rel="noreferrer" className="text-blue-700 underline">{inline(label!)}</a>);
    } else {
      const trail = /[.,;:!?'"]+$/.exec(t)?.[0] ?? '';
      t = t.slice(0, t.length - trail.length);
      out.push(<a key={k} href={t} target="_blank" rel="noreferrer" className="text-blue-700 underline [overflow-wrap:anywhere]">{t}</a>);
      if (trail) out.push(trail);
    }
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/;
const FENCE = /^(\s*)(```|~~~)\s*([\w+#.-]*)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

const indentOf = (l: string) => /^\s*/.exec(l)![0].replace(/\t/g, '    ').length;
const blank = (l: string | undefined) => l === undefined || !l.trim();
const isTable = (lines: string[], i: number) => TABLE_ROW.test(lines[i]!) && TABLE_SEPARATOR.test(lines[i + 1] ?? '');
const startsBlock = (lines: string[], i: number) => {
  const l = lines[i]!;
  return FENCE.test(l) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l) || ITEM.test(l) || isTable(lines, i);
};

function cells(row: string): string[] {
  return row.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
}

function align(sep: string): 'left' | 'center' | 'right' | undefined {
  const left = sep.startsWith(':'), right = sep.endsWith(':');
  return left && right ? 'center' : right ? 'right' : left ? 'left' : undefined;
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="overflow-hidden rounded-lg bg-ink-900 text-ink-100">
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-1 text-[11px] text-ink-300">
        <span className="font-mono">{lang}</span>
        <button type="button" onClick={copy} className="rounded px-1.5 py-0.5 hover:bg-white/10 hover:text-white">{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-5"><code>{code}</code></pre>
    </div>
  );
}

interface Item { lines: string[]; checked: boolean | null }

/** A list starting at lines[i]: items at its indent, with what is indented under each, across blank lines. */
function readList(lines: string[], i: number): { end: number; ordered: boolean; start: number; items: Item[] } {
  const first = ITEM.exec(lines[i]!)!;
  const base = indentOf(lines[i]!);
  const ordered = /\d/.test(first[2]!);
  const sameList = (l: string | undefined) => {
    const m = l === undefined ? null : ITEM.exec(l);
    return !!m && indentOf(l!) < base + 2 && /\d/.test(m[2]!) === ordered;
  };
  const items: Item[] = [];
  while (i < lines.length && sameList(lines[i])) {
    const m = ITEM.exec(lines[i]!)!;
    const contentIndent = base + m[2]!.length + 1;
    const task = /^\[([ xX])\]\s+(.*)$/.exec(m[3]!);
    const body = [task ? task[2]! : m[3]!];
    i++;
    while (i < lines.length) {
      const l = lines[i]!;
      if (blank(l)) {
        let j = i;
        while (j < lines.length && blank(lines[j])) j++;
        if (j < lines.length && indentOf(lines[j]!) > base && !sameList(lines[j])) { body.push(''); i++; continue; }
        break;
      }
      if (indentOf(l) > base && !sameList(l)) body.push(l.slice(Math.min(indentOf(l), contentIndent)));
      else if (!blank(body.at(-1)) && !startsBlock(lines, i)) body.push(l.trim());
      else break;
      i++;
    }
    items.push({ lines: body, checked: task ? task[1] !== ' ' : null });
    let j = i;
    while (j < lines.length && blank(lines[j])) j++;
    if (j > i && sameList(lines[j])) i = j;
  }
  return { end: i, ordered, start: Number.parseInt(first[2]!, 10) || 1, items };
}

const HEADING_CLASS = ['text-base', 'text-[15px]', 'text-sm', 'text-sm', 'text-sm', 'text-sm'];

function blocks(lines: string[], tight = false): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const key = out.length;
    const fence = FENCE.exec(line);
    if (fence) {
      const [, pad, mark, lang] = fence;
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(mark!)) {
        const l = lines[i++]!;
        body.push(l.slice(Math.min(indentOf(l), pad!.length)));
      }
      i++;
      out.push(<CodeBlock key={key} code={body.join('\n')} lang={lang ?? ''} />);
      continue;
    }
    if (isTable(lines, i)) {
      const head = cells(line);
      const aligns = cells(lines[i + 1]!).map(align);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) rows.push(cells(lines[i++]!));
      out.push(
        <div key={key} className="overflow-x-auto rounded-lg border border-ink-200">
          <table className="w-full border-collapse text-left text-[0.92em]">
            <thead className="bg-ink-50">
              <tr>{head.map((c, k) => <th key={k} style={{ textAlign: aligns[k] }} className="border-b border-ink-200 px-2.5 py-1.5 font-semibold text-ink-900">{inline(c)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, n) => (
                <tr key={n} className="border-b border-ink-100 last:border-0 align-top">
                  {head.map((_, k) => <td key={k} style={{ textAlign: aligns[k] }} className="px-2.5 py-1.5 break-words">{inline(r[k] ?? '')}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      const level = h[1]!.length;
      const Tag = `h${Math.min(level + 2, 6)}` as 'h3';
      out.push(<Tag key={key} className={`${HEADING_CLASS[level - 1]} font-semibold text-ink-900`}>{inline(h[2]!)}</Tag>);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push(<hr key={key} className="border-ink-200" />);
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && !blank(lines[i]) && (QUOTE.test(lines[i]!) || !startsBlock(lines, i))) body.push(lines[i++]!.replace(QUOTE, ''));
      out.push(<blockquote key={key} className="space-y-2 border-l-2 border-ink-300 pl-3 text-ink-600">{blocks(body)}</blockquote>);
      continue;
    }
    if (ITEM.test(line)) {
      const list = readList(lines, i);
      i = list.end;
      const tasks = list.items.some(it => it.checked !== null);
      const cls = `space-y-1 ${tasks ? 'list-none pl-1' : list.ordered ? 'list-decimal pl-5' : 'list-disc pl-5'}`;
      const items = list.items.map((it, k) => (
        <li key={k} className="space-y-1">
          {it.checked !== null && <input type="checkbox" checked={it.checked} disabled readOnly className="mr-1.5 align-middle" />}
          {blocks(it.lines, true)}
        </li>
      ));
      out.push(list.ordered
        ? <ol key={key} className={cls} start={list.start === 1 ? undefined : list.start}>{items}</ol>
        : <ul key={key} className={cls}>{items}</ul>);
      continue;
    }
    if (blank(line)) { i++; continue; }
    const para: string[] = [];
    while (i < lines.length && !blank(lines[i]) && !startsBlock(lines, i)) para.push(lines[i++]!);
    const content = inline(para.join('\n'));
    out.push(tight && out.length === 0
      ? <span key={key} className="whitespace-pre-wrap break-words">{content}</span>
      : <p key={key} className="whitespace-pre-wrap break-words">{content}</p>);
  }
  return out;
}

/** Markdown as agents write replies: paragraphs, headings, nested lists, task lists, quotes, rules, pipe tables and fenced code. */
export function Markdown({ text }: { text: string }) {
  return <div className="space-y-2">{blocks(text.split('\n'))}</div>;
}
