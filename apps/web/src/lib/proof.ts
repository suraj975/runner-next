export interface ProofItem { ok: boolean | null; text: string }

function parse<T>(s: string | undefined): T | null {
  try { return s ? JSON.parse(s) as T : null; } catch { return null; }
}

/**
 * What the evidence proves before a push, one line each: the runner's checks, the review, and the browser check if
 * one ran. A browser check of another commit than `headCommit` proves nothing about this one, and says so.
 * `skippedBy`: who went on without the browser check their environment leaves to them.
 */
export function proof(evidence: Record<string, string>, headCommit: string | null, skippedBy: string | null = null): ProofItem[] {
  const v = parse<{ status: string; failure?: string | null; checks: Array<{ name: string }> }>(evidence.verification);
  const r = parse<{ verdict?: string }>(evidence.review);
  const ui = parse<{ commit?: string; criteria: Array<{ status: string }> }>(evidence.ui_check);
  const items: ProofItem[] = [
    !v ? { ok: null, text: 'Checks not run yet' }
      : v.status === 'pass' ? { ok: true, text: `Checks passed${v.checks.length ? ` (${v.checks.map(c => c.name).join(', ')})` : ''}` }
      : { ok: false, text: `Checks failed${v.failure ? `: ${v.failure}` : ''}` },
    r?.verdict ? { ok: r.verdict === 'approve', text: `Review: ${r.verdict.replace(/_/g, ' ')}` } : { ok: null, text: 'Not reviewed yet' },
  ];
  if (skippedBy && ui?.commit !== headCommit) {
    items.push({ ok: null, text: `Browser check skipped by ${skippedBy}` });
  } else if (ui && ui.commit !== headCommit) {
    items.push({ ok: null, text: 'Browser check is from an earlier commit' });
  } else if (ui) {
    const visible = ui.criteria.filter(c => c.status !== 'code_level');
    const failed = visible.filter(c => c.status === 'failed').length;
    items.push(failed
      ? { ok: false, text: `Browser check: ${failed} of ${visible.length} UI criteria failed (not blocking)` }
      : { ok: true, text: `Browser check: ${visible.length} UI criteria passed` });
  }
  return items;
}
