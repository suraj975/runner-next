/** Plan text with `code` shown as code; inline, so a line clamp still applies. */
export function Inline({ text }: { text: string }) {
  return <>{text.split(/(`[^`]+`)/).map((part, i) => part.startsWith('`') && part.endsWith('`') && part.length > 2
    ? <code key={i} className="rounded bg-ink-100 px-1 font-mono text-[0.9em] text-ink-800 [overflow-wrap:anywhere]">{part.slice(1, -1)}</code>
    : part)}</>;
}
