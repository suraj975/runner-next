import { describe, it, expect } from 'vitest';
import { FakeAdapter } from '@runner-next/providers';
import { takeCodexUpdates, type CodexUpdateAnswer } from '../src/codex-update.js';

function asked(o: { busy?: boolean; update?: () => Promise<void> }) {
  const codex = new FakeAdapter(() => [], { name: 'codex' });
  let version = '0.160.1';
  codex.version = async () => version;
  codex.update = o.update ?? (async () => { version = '0.180.0'; });
  const answers: CodexUpdateAnswer[] = [];
  let updated = 0;
  const run = takeCodexUpdates({ client: { codexUpdates: async () => [{ id: 'u1' }], answerCodexUpdate: async (_, b) => { answers.push(b); } }, codex, busy: () => o.busy ?? false, onUpdated: () => { updated++; }, log: () => {} });
  return run.then(() => ({ answers, updated }));
}

describe('updating Codex from Settings (plan 73)', () => {
  it('updates it, says the new version and has the models listed again', async () => {
    expect(await asked({})).toEqual({ answers: [{ ok: true, version: '0.180.0' }], updated: 1 });
  });
  it('waits for the work in progress', async () => {
    expect(await asked({ busy: true })).toMatchObject({ answers: [{ ok: false, code: 'codex_in_use' }], updated: 0 });
  });
  it('says why it failed', async () => {
    expect(await asked({ update: async () => { throw new Error('no permission'); } })).toEqual({ answers: [{ ok: false, code: 'codex_update_failed', error: 'no permission' }], updated: 0 });
  });
});
