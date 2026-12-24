import { useEffect, useState } from 'react';
import { BUILTIN_MODELS } from '@runner-next/core';
import { api, type AgentModels } from './api';

const BUILTIN: AgentModels[] = [
  { provider: 'claude', source: 'builtin', models: BUILTIN_MODELS.claude },
  { provider: 'codex', source: 'builtin', models: BUILTIN_MODELS.codex },
];

let pending: Promise<AgentModels[]> | null = null;

/** The agents' model lists, fetched once per page load; the built-in lists until the answer comes. */
export function useModels(): AgentModels[] {
  const [agents, setAgents] = useState<AgentModels[]>(BUILTIN);
  useEffect(() => {
    let live = true;
    pending ??= api.models().catch(e => { pending = null; throw e; });
    pending.then(a => { if (live) setAgents(a); }, () => {});
    return () => { live = false; };
  }, []);
  return agents;
}

/** The lists are asked for again, as after a maker was connected. */
export function forgetModels(): void {
  pending = null;
}

/** The Subagents switch's note when the job's agent is Codex, which has no subagents. */
export const CODEX_NO_SUBAGENTS = 'Codex cannot use subagents: with Codex as the agent this does nothing.';
