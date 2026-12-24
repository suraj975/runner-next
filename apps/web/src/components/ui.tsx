import type { ButtonHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { Switch as ShadSwitch } from './shadcn/switch';
import type { JobStatus } from '@runner-next/core';

const STATUS_TONE: Record<JobStatus, { pill: string; dot: string }> = {
  queued: { pill: 'bg-ink-100 text-ink-600 border-ink-300', dot: 'bg-ink-400' },
  preflight: { pill: 'bg-blue-50 text-blue-700 border-blue-50', dot: 'bg-blue-500' },
  running: { pill: 'bg-blue-50 text-blue-700 border-blue-50', dot: 'bg-blue-500 animate-pulse' },
  waiting: { pill: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
  needs_input: { pill: 'bg-rose-50 text-rose-700 border-rose-200', dot: 'bg-rose-500' },
  paused: { pill: 'bg-ink-100 text-ink-600 border-ink-300', dot: 'bg-ink-400' },
  cancelled: { pill: 'bg-ink-100 text-ink-500 border-ink-300', dot: 'bg-ink-400' },
  done: { pill: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
};

export const statusDot = (s: JobStatus) => STATUS_TONE[s].dot;

export function StatusBadge({ status }: { status: JobStatus }) {
  return (
    <span className={`inline-flex h-[22px] items-center gap-1.5 rounded-full border px-2 text-xs font-medium ${STATUS_TONE[status].pill}`}>
      <span className={`size-1.5 rounded-full ${STATUS_TONE[status].dot}`} />{status}
    </span>
  );
}

type Tone = 'primary' | 'danger' | 'plain' | 'ghost';
const TONE: Record<Tone, string> = {
  primary: 'bg-brand text-on-brand hover:bg-brand-hover',
  danger: 'bg-white text-rose-700 border border-rose-200 hover:bg-rose-50',
  plain: 'bg-white text-ink-900 border border-ink-300 hover:bg-ink-50',
  ghost: 'text-ink-500 hover:bg-ink-100 hover:text-ink-900',
};

export function Button({ tone = 'plain', className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }) {
  return <button {...rest} className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-[13px] font-medium transition-colors disabled:opacity-50 ${TONE[tone]} ${className}`} />;
}

export function Card({ title, children, actions, description }: { title: string; children: ReactNode; actions?: ReactNode; description?: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-xl border border-ink-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-200 px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-ink-900">{title}</h2>
          {description && <p className="mt-0.5 text-[13px] text-ink-500">{description}</p>}
        </div>
        {actions}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

/** A plain titled section inside a tab, without the card frame. */
export function Section({ title, children, actions, className = '' }: { title: string; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={className}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-500">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

export const inputClass = 'w-full rounded-md border border-ink-300 bg-white px-3 py-1.5 text-sm text-ink-900 outline-none transition-colors placeholder:text-ink-500 hover:border-ink-400 focus:border-brand focus:ring-2 focus:ring-brand-soft disabled:opacity-50';

const Chevron = ({ className = 'size-4' }: { className?: string }) => (
  <svg viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4.5 6.5 8 10l3.5-3.5" /></svg>
);

/** A native select (keyboard, screen readers and the phone's own picker) drawn like the other controls. */
export function Select({ className = '', size = 'md', children, ...rest }: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & { size?: 'sm' | 'md' }) {
  return (
    <span className={`relative inline-flex min-w-0 ${className}`}>
      <select {...rest}
        className={`w-full min-w-0 cursor-pointer appearance-none truncate rounded-md border border-ink-300 bg-white pr-8 text-ink-900 outline-none transition-colors hover:border-ink-400 focus:border-brand focus:ring-2 focus:ring-brand-soft disabled:cursor-not-allowed disabled:opacity-50 ${size === 'sm' ? 'h-7 pl-2 text-xs' : 'h-9 pl-3 text-sm'}`}>
        {children}
      </select>
      <Chevron className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-ink-500" />
    </span>
  );
}

/** A form field: the label above, the control, and an optional hint under it. */
export function Field({ label, hint, children, className = '' }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="mb-1.5 block text-[13px] font-medium text-ink-900">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs leading-5 text-ink-500">{hint}</span>}
    </label>
  );
}

/** An on/off switch (shadcn/Radix) with a label and a line of explanation. */
export function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink-900">{label}</span>
        {hint && <span className="mt-0.5 block text-[13px] leading-5 text-ink-500">{hint}</span>}
      </span>
      <ShadSwitch checked={checked} onCheckedChange={onChange} className="mt-0.5 data-[state=checked]:bg-brand" />
    </label>
  );
}

export { Chevron };

export function ErrorText({ error }: { error: string | null }) {
  return error ? <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p> : null;
}

/** A page's title, one line about it, and its actions on the right. */
export function PageHeader({ title, children, subtitle }: { title: string; subtitle?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-ink-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-500">{subtitle}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** A page of one box: the title and what it is for above, the box below. */
export function Panel({ title, description, children }: { title: string; description: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <PageHeader title={title} subtitle={description} />
      <div className="rounded-xl border border-ink-200 bg-white p-5">{children}</div>
    </section>
  );
}
