import { describe, it, expect } from 'vitest';
import type { ConnectedMaker } from '@runner-next/core';
import { FakeAdapter, type ProviderAdapter } from '@runner-next/providers';
import { followMakers, makerProblem, type Makers } from '../src/makers.js';

const maker = (over: Partial<ConnectedMaker> = {}): ConnectedMaker => ({
  id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://maker.example', secret: 'MODEL_KEY_DEEPSEEK', models: [{ id: 'm1', label: 'M1', images: false }], repoIds: ['repo-1'], updatedAt: '2026-12-23T00:00:00Z', ...over,
});

describe('following the makers connected in Settings (plan 73)', () => {
  it('adds an agent for each, renews it when it changes, and takes it away', async () => {
    const claude = new FakeAdapter(() => []);
    const adapters: Record<string, ProviderAdapter> = { claude };
    const known: Makers = new Map();
    let changes = 0;
    const follow = (list: ConnectedMaker[]) => followMakers({ client: { makers: async () => list }, known, adapters, adapter: m => new FakeAdapter(() => [], { name: m.id }), onChange: () => { changes++; } });
    await follow([maker()]);
    const first = adapters.deepseek;
    expect(Object.keys(adapters)).toEqual(['claude', 'deepseek']);
    await follow([maker()]);
    expect([adapters.deepseek === first, changes]).toEqual([true, 1]);
    await follow([maker({ updatedAt: '2026-12-24T00:00:00Z' })]);
    expect([adapters.deepseek === first, changes]).toEqual([false, 2]);
    await follow([]);
    expect([adapters, changes]).toEqual([{ claude }, 3]);
  });

  it('says why a maker cannot work on a project', () => {
    const known: Makers = new Map([['deepseek', maker()]]);
    expect(makerProblem(known, 'claude', 'repo-2')).toBeNull();
    expect(makerProblem(known, 'deepseek', 'repo-1')).toBeNull();
    expect(makerProblem(known, 'deepseek', 'repo-2')).toContain('may not be used in this project');
    expect(makerProblem(known, 'kimi', 'repo-1')).toContain('Kimi is not connected');
  });
});
