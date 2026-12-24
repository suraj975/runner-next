import type { ModelInfo, PhaseAgent, ProviderName } from '@runner-next/core';
import { agentName, modelName, splitEffort, withEffort } from '@runner-next/core';
import { ChevronDownIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/utils';
import type { AgentModels } from '../lib/api';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from './shadcn/dropdown-menu';

export type { AgentModels };

/** The newest models stay in view; older ones wait under "More models". */
const TOP = 4;
const SAME = '__same';

/** What the person calls it: a service they added has the name they gave it. */
export const agentLabel = (agents: AgentModels[], provider: ProviderName) => agents.find(a => a.provider === provider)?.label ?? agentName(provider);

export function describeAgent(agents: AgentModels[], choice: PhaseAgent): string {
  const { id, effort } = splitEffort(choice.provider, choice.model);
  const model = agents.find(a => a.provider === choice.provider)?.models.find(m => (id ? m.id === id : m.isDefault));
  const name = model?.label ?? (choice.provider === 'codex' && id ? modelName('codex', id) : id || 'its default model');
  return `${agentLabel(agents, choice.provider)} · ${name}${effort ? ` · ${effort}` : ''}`;
}

/**
 * Picks an agent and one of its models from the lists the runner reported. `sameAs` adds "Same as the job" (null);
 * `liveProvider` is the agent running the phase now: another agent can only take over from the next phase run.
 * `project` is where the work happens: a maker that may not work there is shown and cannot be picked. `trigger` opens
 * the list in place of the usual button.
 */
export function ModelPicker({ label, agents, value, sameAs, liveProvider, project, trigger, onChange, className }: {
  label: string;
  agents: AgentModels[];
  value: PhaseAgent | null;
  sameAs?: PhaseAgent;
  liveProvider?: ProviderName;
  project?: { id: string; name: string } | null;
  trigger?: ReactNode;
  onChange: (choice: PhaseAgent | null) => void;
  className?: string;
}) {
  const current = value ?? sameAs ?? null;
  const parts = current ? splitEffort(current.provider, current.model) : null;
  const selected = value ? `${value.provider}|${parts!.id}` : SAME;
  const efforts = value && value.provider === 'codex'
    ? agents.find(a => a.provider === 'codex')?.models.find(m => m.id === parts!.id)?.efforts ?? []
    : [];

  const pick = (v: string) => {
    if (v === SAME) return onChange(null);
    const [provider, id] = v.split('|') as [ProviderName, string];
    const models = agents.find(a => a.provider === provider)?.models ?? [];
    const keep = provider === value?.provider && parts?.effort && models.find(m => m.id === id)?.efforts.includes(parts.effort) ? parts.effort : null;
    onChange({ provider, model: withEffort(id, keep) });
  };

  const item = (provider: ProviderName, m: ModelInfo, off: boolean) => (
    <DropdownMenuRadioItem key={m.id} value={`${provider}|${m.id}`} disabled={off} className="items-start py-1.5">
      <span className="min-w-0">
        <span className="block text-[13px] text-ink-900">
          {m.label}
          {liveProvider && provider !== liveProvider && <span className="ml-1.5 text-[11px] text-amber-700">from the next phase</span>}
        </span>
        <span className="block truncate text-xs text-ink-500">{m.description}</span>
      </span>
    </DropdownMenuRadioItem>
  );

  return (
    <DropdownMenu>
      {trigger ? <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger> : <DropdownMenuTrigger aria-label={label}
        className={cn('inline-flex h-8 max-w-full items-center gap-1.5 rounded-md border border-ink-300 bg-white px-2.5 text-[13px] text-ink-900 hover:border-ink-400 focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand-soft focus-visible:outline-none', className)}>
        <span className="truncate">{value ? describeAgent(agents, value) : `Same as the job${sameAs ? ` · ${describeAgent(agents, sameAs)}` : ''}`}</span>
        <ChevronDownIcon className="ml-auto size-3.5 shrink-0 text-ink-500" aria-hidden />
      </DropdownMenuTrigger>}
      <DropdownMenuContent align="start" className="max-h-[70vh] w-80 overflow-y-auto">
        <DropdownMenuRadioGroup value={selected} onValueChange={pick}>
          {sameAs && <>
            <DropdownMenuRadioItem value={SAME} className="text-[13px]">Same as the job</DropdownMenuRadioItem>
            <DropdownMenuSeparator />
          </>}
          {agents.map((a, i) => {
            const off = Boolean(project && a.repoIds && !a.repoIds.includes(project.id));
            return (
            <div key={a.provider} role="group" aria-label={agentLabel(agents, a.provider)}>
              {i > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="flex items-center justify-between text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">
                {agentLabel(agents, a.provider)}
                {off && <span className="font-normal tracking-normal normal-case">not {project!.name}</span>}
                {a.source === 'builtin' && <span className="font-normal tracking-normal normal-case" title="No runner has reported this agent's own list yet">Built-in list</span>}
              </DropdownMenuLabel>
              {a.models.slice(0, TOP).map(m => item(a.provider, m, off))}
              {a.models.length > TOP && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="pl-8 text-[13px] text-ink-600">More models</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-[60vh] w-72 overflow-y-auto">
                    <DropdownMenuRadioGroup value={selected} onValueChange={pick}>
                      {a.models.slice(TOP).map(m => item(a.provider, m, off))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
            </div>
            );
          })}
        </DropdownMenuRadioGroup>
        {efforts.length > 0 && <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase">Reasoning effort</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={parts!.effort ?? ''} onValueChange={e => onChange({ provider: 'codex', model: withEffort(parts!.id, e || null) })}>
            <DropdownMenuRadioItem value="" className="text-[13px]">Model default</DropdownMenuRadioItem>
            {efforts.map(e => <DropdownMenuRadioItem key={e} value={e} className="text-[13px]">{e}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </>}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className="text-[13px] text-brand-text"><a href="#/settings/models">Connect another model</a></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
