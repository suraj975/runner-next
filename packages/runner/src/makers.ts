import { agentName, isMaker, type ConnectedMaker } from '@runner-next/core';
import { MakerAdapter, type ProviderAdapter } from '@runner-next/providers';
import type { SecretStore } from './secrets.js';

/** The makers this runner knows of now, by their provider name. */
export type Makers = Map<string, ConnectedMaker>;

export const makerAdapter = (secrets: Pick<SecretStore, 'get'>) => (m: ConnectedMaker): ProviderAdapter =>
  new MakerAdapter({ id: m.id, label: m.label, baseUrl: m.baseUrl, models: m.models, key: m.secret ? () => secrets.get(m.secret!) : null });

/** Gives the runner an agent for each maker connected in Settings, and takes away those that are not any more (plan 73). */
export async function followMakers(d: {
  client: { makers(): Promise<ConnectedMaker[]> }; known: Makers; adapters: Record<string, ProviderAdapter>; adapter: (m: ConnectedMaker) => ProviderAdapter; onChange: () => void;
}): Promise<void> {
  const makers = await d.client.makers();
  if (JSON.stringify(makers) === JSON.stringify([...d.known.values()])) return;
  for (const id of d.known.keys()) if (!makers.some(m => m.id === id)) delete d.adapters[id];
  d.known.clear();
  for (const m of makers) {
    d.known.set(m.id, m);
    d.adapters[m.id] = d.adapter(m);
  }
  d.onChange();
}

/** Why a maker cannot work on this project now, checked again before each step: it may have been unticked since the job was made. */
export function makerProblem(makers: Makers, provider: string, repoId: string): string | null {
  if (!isMaker(provider)) return null;
  const m = makers.get(provider);
  if (!m) return `${agentName(provider)} is not connected. Connect it in Settings under Models, or pick another model.`;
  return m.repoIds.includes(repoId) ? null : `${m.label} may not be used in this project. Tick the project in Settings under Models, or pick another model.`;
}
