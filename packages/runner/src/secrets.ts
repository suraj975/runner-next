import type { SecretStore } from '@runner-next/providers';
import { RUNNER_CONNECTION_SECRETS } from '@runner-next/core';

export { createSecretStore, FileSecretStore, KeychainSecretStore, spawnSecurity, type SecretStore, type SecurityCommand } from '@runner-next/providers';

export type PendingSecret =
  | { name: string; action: 'set'; value: string; revision: number }
  | { name: string; action: 'delete'; revision: number };

export interface SecretsClient {
  pendingSecrets(): Promise<{ secrets: PendingSecret[]; names: string[] }>;
  confirmSecret(name: string, body: { outcome: 'stored' | 'deleted' | 'failed'; revision: number; detail?: string }): Promise<void>;
}

/**
 * Applies the sets and deletes the operator made on the Runners page to this runner's store and confirms each.
 * Returns the variable names the added servers use, for the hello. A value is never logged.
 */
export async function applyPendingSecrets(d: { client: SecretsClient; store: SecretStore; log: (line: string) => void }): Promise<string[]> {
  const { secrets, names } = await d.client.pendingSecrets();
  for (const s of secrets) {
    try {
      if (s.action === 'set') await d.store.set(s.name, s.value);
      else await d.store.delete(s.name);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const detail = s.action === 'set' ? message.replaceAll(s.value, '***') : message;
      d.log(`secret ${s.name} not ${s.action === 'set' ? 'stored' : 'deleted'}: ${detail}`);
      await d.client.confirmSecret(s.name, { outcome: 'failed', revision: s.revision, detail });
      continue;
    }
    const outcome = s.action === 'set' ? 'stored' : 'deleted';
    await d.client.confirmSecret(s.name, { outcome, revision: s.revision });
    d.log(`secret ${s.name} ${outcome}`);
  }
  return names;
}

/**
 * The code-host tokens saved in Settings, for `setup` and `verify` commands: a private package feed reads its token
 * from the environment (plan 62). The test logins are not among them; they are the browser check's alone.
 */
export async function checkEnv(store: Pick<SecretStore, 'get'>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of ['GITHUB_TOKEN', 'AZURE_DEVOPS_EXT_PAT'] as const) {
    const saved = await store.get(name);
    if (saved) out[name] = saved;
  }
  return out;
}

/** The runner's environment with the connection secrets saved from Settings laid over it: a saved value wins. */
export async function withSavedSecrets(env: Record<string, string | undefined>, store: SecretStore): Promise<Record<string, string | undefined>> {
  const out = { ...env };
  for (const name of RUNNER_CONNECTION_SECRETS) {
    const saved = await store.get(name);
    if (saved) out[name] = saved;
  }
  return out;
}
