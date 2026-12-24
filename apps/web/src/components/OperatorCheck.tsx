import type { ReactNode } from 'react';
import { inAppWords } from '../lib/desktop';
import type { OperatorCheckNotice } from '../lib/stop-notice';

/**
 * A job whose environment leaves the browser check to the operator (plan 25): the headless browser cannot sign in there,
 * so the operator runs the app and checks it in their own Chrome with Claude, or goes on without a check. The apps bar
 * sits under the heading, with Continue without a browser check beside its buttons.
 */
export function OperatorCheck({ environment, notice, running = false, children }: { environment: string | null; notice?: OperatorCheckNotice | null; running?: boolean; children?: ReactNode }) {
  const title = inAppWords(notice?.title ?? 'Check this change in your Chrome');
  return (
    <section aria-label={title} className={`min-w-0 space-y-2.5 rounded-lg border p-3 ${notice?.blocked ? 'border-rose-200 bg-rose-50' : running ? 'border-blue-200 bg-blue-50' : 'border-amber-200 bg-amber-50'}`}>
      <div className="flex items-start gap-2.5">
        <span className={`mt-1.5 size-2 shrink-0 rounded-full ${notice?.blocked ? 'bg-rose-500' : running ? 'bg-blue-500' : 'bg-amber-500'}`} />
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold text-ink-900">{title}</h3>
          <p className="text-xs text-ink-600 [overflow-wrap:anywhere]" {...(notice?.blocked ? { role: 'alert' } : {})}>
            {inAppWords(notice?.text ?? `${environment ?? 'This environment'} needs a sign-in the automatic browser check cannot make. Run the app and check it in your own Chrome; the job goes on when the check is recorded.`)}
          </p>
        </div>
      </div>
      {children}
    </section>
  );
}
