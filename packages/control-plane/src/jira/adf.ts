import { attachmentKind } from '@runner-next/core';

/** Atlassian Document Format (Jira's rich text) to Markdown, for the agent to read. */

interface Node {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  content?: Node[];
}

// Set for the length of one synchronous adfToMarkdown call.
let nameOf: (filename: string) => string = f => f;

function media(n: Node): string {
  const filename = String(n.attrs?.alt ?? n.attrs?.__fileName ?? '');
  // Jira names no file here, and it need not be a picture: the Attachments list has it.
  if (!filename) return '[attached file]';
  return `[${attachmentKind(filename, '') === 'image' ? 'image' : 'file'}: ${nameOf(filename)}]`;
}

function inline(nodes: Node[] = []): string {
  return nodes.map(n => {
    switch (n.type) {
      case 'text': {
        let s = n.text ?? '';
        for (const m of n.marks ?? []) {
          if (m.type === 'code') s = `\`${s}\``;
          else if (m.type === 'strong') s = `**${s}**`;
          else if (m.type === 'em') s = `*${s}*`;
          else if (m.type === 'strike') s = `~~${s}~~`;
          else if (m.type === 'link') s = `[${s}](${String(m.attrs?.href ?? '')})`;
        }
        return s;
      }
      case 'hardBreak': return '\n';
      case 'media':
      case 'mediaInline': return media(n);
      case 'mention': return String(n.attrs?.text ?? '@someone');
      case 'emoji': return String(n.attrs?.text ?? n.attrs?.shortName ?? '');
      case 'inlineCard': return String(n.attrs?.url ?? '');
      case 'status': return `[${String(n.attrs?.text ?? '')}]`;
      case 'date': return n.attrs?.timestamp ? new Date(Number(n.attrs.timestamp)).toISOString().slice(0, 10) : '';
      default: return n.content ? inline(n.content) : (n.text ?? '');
    }
  }).join('');
}

function list(n: Node, depth: number, ordered: boolean): string {
  const pad = '  '.repeat(depth);
  return (n.content ?? []).map((item, i) => {
    const marker = ordered ? `${i + 1}.` : '-';
    const parts = (item.content ?? []).map(child =>
      child.type === 'bulletList' || child.type === 'orderedList'
        ? list(child, depth + 1, child.type === 'orderedList')
        : `${pad}${marker} ${block(child, depth).replace(/\n/g, `\n${pad}  `)}`);
    return parts.join('\n');
  }).join('\n');
}

const cellText = (c: Node) => blocks(c.content ?? [], 0).replace(/\n+/g, ' ').replace(/\|/g, '\\|');

function block(n: Node, depth = 0): string {
  switch (n.type) {
    case 'paragraph': return inline(n.content);
    case 'heading': return `${'#'.repeat(Math.min(6, Number(n.attrs?.level ?? 1)))} ${inline(n.content)}`;
    case 'bulletList': return list(n, depth, false);
    case 'orderedList': return list(n, depth, true);
    case 'codeBlock': return `\`\`\`${String(n.attrs?.language ?? '')}\n${inline(n.content)}\n\`\`\``;
    case 'rule': return '---';
    case 'blockquote':
    case 'panel': return blocks(n.content ?? [], depth).split('\n').map(l => `> ${l}`.trimEnd()).join('\n');
    case 'table': {
      const rows = (n.content ?? []).map(r => `| ${(r.content ?? []).map(cellText).join(' | ')} |`);
      if (rows.length === 0) return '';
      const width = (n.content?.[0]?.content ?? []).length;
      return [rows[0], `| ${Array(width).fill('---').join(' | ')} |`, ...rows.slice(1)].join('\n');
    }
    case 'mediaSingle':
    case 'mediaGroup': return (n.content ?? []).filter(c => c.type === 'media').map(media).join(' ');
    default: return n.content ? (n.content.every(c => c.type === 'text' || !c.content) ? inline(n.content) : blocks(n.content, depth)) : (n.text ?? '');
  }
}

function blocks(nodes: Node[], depth: number): string {
  return nodes.map(n => block(n, depth)).filter(s => s.length > 0).join('\n\n');
}

/** `fileName` maps an inline image's file name to the name it was downloaded under. */
export function adfToMarkdown(value: unknown, fileName: (filename: string) => string = f => f): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  const n = value as Node;
  nameOf = fileName;
  try {
    return (n.type === 'doc' ? blocks(n.content ?? [], 0) : block(n)).trim();
  } finally {
    nameOf = f => f;
  }
}
