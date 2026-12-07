const NUMBERED_LIST = /^\s*\d+[.)]\s/;
const LIST_MARK = /(^|\s)(\d+[.)]|[-*•])(?=\s|$)/g;
const CODE = /`[^`]*`/g;

/**
 * The line under a step title: the first real sentence of a prose step, without list numbers or lead-ins such as
 * "In each file:". A step written as a numbered to-do list gets none; its first item ("Test first") is not a summary.
 */
export function stepGist(detail: string): string {
  if (NUMBERED_LIST.test(detail)) return '';
  const codes: string[] = [];
  const masked = detail.replace(CODE, c => `\u0000${codes.push(c) - 1}\u0000`).replace(LIST_MARK, ' ');
  const sentence = masked.split(/(?<=[.!?:])\s+|\n+/).map(s => s.trim()).find(s => !s.endsWith(':') && /\p{L}{2,}/u.test(s)) ?? '';
  return sentence.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[Number(i)]!);
}
