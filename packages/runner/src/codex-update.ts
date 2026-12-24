import type { ProviderAdapter } from '@runner-next/providers';

export type CodexUpdateAnswer = { ok: true; version: string } | { ok: false; code: string; error: string };

/** Updates Codex when the Settings page asks (plan 73), never while an agent works: a job must not see it change under it. */
export async function takeCodexUpdates(d: {
  client: { codexUpdates(): Promise<Array<{ id: string }>>; answerCodexUpdate(id: string, body: CodexUpdateAnswer): Promise<void> };
  codex: ProviderAdapter | undefined; busy: () => boolean; onUpdated: () => void; log: (line: string) => void;
}): Promise<void> {
  for (const { id } of await d.client.codexUpdates()) {
    let answer: CodexUpdateAnswer;
    if (d.busy()) answer = { ok: false, code: 'codex_in_use', error: 'A job or a session is working on this runner. Update when it has finished.' };
    else {
      try {
        await d.codex!.update!();
        answer = { ok: true, version: await d.codex!.version!() ?? '' };
        d.log(`codex updated to ${answer.version}`);
        d.onUpdated();
      } catch (e) {
        answer = { ok: false, code: 'codex_update_failed', error: (e instanceof Error ? e.message : String(e)).slice(-1500) };
        d.log(`codex update failed: ${answer.error}`);
      }
    }
    await d.client.answerCodexUpdate(id, answer);
  }
}
