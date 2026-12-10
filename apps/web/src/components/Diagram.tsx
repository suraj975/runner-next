import { useEffect, useId, useState } from 'react';

type Drawn = { svg: string } | { error: string } | null;

/** Mermaid is large; it loads the first time a diagram is shown. Strict mode: no scripts, no click callbacks, labels as text. */
async function draw(id: string, code: string): Promise<string> {
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'default' });
  // render() leaves its own error picture on the page when the text is wrong; parse() only throws.
  await mermaid.parse(code);
  try {
    return (await mermaid.render(id, code)).svg;
  } finally {
    document.getElementById(`d${id}`)?.remove();
  }
}

/** A Mermaid block drawn as a diagram, with its text one click away (plan 47). */
export function Diagram({ code }: { code: string }) {
  const id = `d${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const [drawn, setDrawn] = useState<Drawn>(null);
  const [showCode, setShowCode] = useState(false);
  const [large, setLarge] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    draw(id, code).then(svg => { if (live) setDrawn({ svg }); }, e => { if (live) setDrawn({ error: (e instanceof Error ? e.message : String(e)).split('\n')[0]! }); });
    return () => { live = false; };
  }, [id, code]);

  useEffect(() => {
    if (!large) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLarge(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [large]);

  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  const text = <pre className="overflow-x-auto bg-ink-900 p-3 font-mono text-xs leading-5 text-ink-100"><code>{code}</code></pre>;

  if (drawn && 'error' in drawn) {
    return (
      <div className="overflow-hidden rounded-lg border border-ink-200">
        <p className="border-b border-ink-200 bg-amber-50 px-3 py-2 text-xs text-ink-800">This diagram could not be drawn ({drawn.error}). Its text is below.</p>
        {text}
      </div>
    );
  }
  const tab = (on: boolean) => `rounded px-2.5 py-0.5 ${on ? 'bg-white font-semibold text-ink-900 shadow-sm' : 'text-ink-500'}`;
  return (
    <div className="overflow-hidden rounded-lg border border-ink-200 bg-white">
      <div className="flex items-center gap-2 border-b border-ink-200 px-3 py-1 text-[11px] text-ink-500">
        <span className="font-mono">mermaid</span>
        <span className="flex-1" />
        <span role="group" aria-label="Show as" className="inline-flex rounded-md bg-ink-100 p-0.5">
          <button type="button" aria-pressed={!showCode} onClick={() => setShowCode(false)} className={tab(!showCode)}>Diagram</button>
          <button type="button" aria-pressed={showCode} onClick={() => setShowCode(true)} className={tab(showCode)}>Code</button>
        </span>
        <button type="button" onClick={copy} className="rounded px-1.5 py-0.5 hover:bg-ink-100">{copied ? 'Copied' : 'Copy'}</button>
        <button type="button" aria-label="Open larger" disabled={!drawn} onClick={() => setLarge(true)} className="rounded p-1 hover:bg-ink-100 disabled:opacity-40">
          <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></svg>
        </button>
      </div>
      {showCode ? text
        : drawn ? <div role="img" aria-label="Diagram" className="flex justify-center overflow-x-auto p-3 [&_svg]:h-auto [&_svg]:max-w-full" dangerouslySetInnerHTML={{ __html: drawn.svg }} />
        : <p className="px-3 py-6 text-center text-xs text-ink-500">Drawing the diagram…</p>}
      {large && drawn && (
        <div role="dialog" aria-modal="true" aria-label="Diagram" className="fixed inset-0 z-50 flex flex-col bg-white">
          <div className="flex items-center justify-end border-b border-ink-200 px-4 py-2">
            <button type="button" onClick={() => setLarge(false)} className="rounded-md border border-ink-300 px-3 py-1 text-sm text-ink-900 hover:bg-ink-50">Close</button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-6 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-none" dangerouslySetInnerHTML={{ __html: drawn.svg }} />
        </div>
      )}
    </div>
  );
}
