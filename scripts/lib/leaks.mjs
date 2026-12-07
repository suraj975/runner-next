const PLACEHOLDER_USERS = new Set(['me', 'you', 'user', 'runner']);
const EXAMPLE_DOMAIN = /(^|\.)example\.(com|org|net)$|\.(test|example|invalid|localhost)$/i;
const PLACEHOLDER_TOKEN = /REPLACE|EXAMPLE|YOUR_/;

const CHECKS = [
  {
    kind: 'home_path',
    re: /\/(?:Users|home)\/([A-Za-z0-9._-]+)/g,
    keep: m => m[1].length > 1 && !PLACEHOLDER_USERS.has(m[1]),
  },
  {
    kind: 'private_ip',
    re: /(?<![\d.])(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}(?![\d.])/g,
    keep: m => {
      const [a, b] = [Number(m[1]), Number(m[2])];
      return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
    },
  },
  {
    kind: 'email',
    re: /(?<![\w.@/:-])([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g,
    keep: m => m[1] !== 'git' && !EXAMPLE_DOMAIN.test(m[2]),
  },
  {
    kind: 'token',
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|xox[abprs]-[A-Za-z0-9-]{10,}|rn_[urc]_[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,})/g,
    keep: m => !PLACEHOLDER_TOKEN.test(m[0]),
  },
];

/** What in one file must not be published: home paths, private addresses, real emails, tokens, denied words. */
export function leaksIn(file, text, denyWords) {
  const deny = denyWords.filter(Boolean).map(w => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'));
  const out = [];
  text.split('\n').forEach((line, i) => {
    if (line.includes('public-ok')) return;
    for (const c of CHECKS) {
      for (const m of line.matchAll(c.re)) if (c.keep(m)) out.push({ file, line: i + 1, kind: c.kind, text: m[0] });
    }
    for (const re of deny) for (const m of line.matchAll(re)) out.push({ file, line: i + 1, kind: 'denied_word', text: m[0] });
  });
  return out;
}
