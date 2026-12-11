import { useState } from 'react';
import { DOMAIN_CHOICES } from '@runner-next/core';
import { ApiError } from '../lib/api';
import { Button } from './ui';

/**
 * The agent's question for a site its commands cannot reach (plan 44). Allowing adds the domain first, then answers,
 * so the session that starts again can reach it.
 */
export function DomainRequest({ host, question, repoName, allow, answer }: {
  host: string; question: string; repoName: string;
  allow: (scope: 'all' | 'repo') => Promise<void>; answer: (text: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reason = question.replace(`The agent needs to reach ${host}: `, '');

  const decide = async (scope: 'all' | 'repo' | null) => {
    setBusy(true);
    setError(null);
    try {
      if (scope) {
        try {
          await allow(scope);
        } catch (e) {
          if (!(e instanceof ApiError && e.code === 'domain_exists')) throw e;
        }
      }
      await answer(scope === 'all' ? DOMAIN_CHOICES.all : scope === 'repo' ? DOMAIN_CHOICES.repo : DOMAIN_CHOICES.no);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="The agent needs a site" className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
      <p className="text-[13px] font-semibold text-ink-900">The agent needs a site</p>
      <p className="text-[13px] text-ink-700">
        Its commands cannot reach <span className="font-mono font-medium text-ink-900">{host}</span>. {reason}
      </p>
      <p className="text-xs text-ink-500">Allowing it adds it to Settings, and the agent goes on with it. You can remove it there later.</p>
      <div className="flex flex-wrap gap-2">
        <Button tone="primary" disabled={busy} onClick={() => void decide('all')}>{DOMAIN_CHOICES.all}</Button>
        <Button disabled={busy} onClick={() => void decide('repo')}>Allow for {repoName}</Button>
        <Button disabled={busy} onClick={() => void decide(null)}>{DOMAIN_CHOICES.no}</Button>
      </div>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </section>
  );
}
