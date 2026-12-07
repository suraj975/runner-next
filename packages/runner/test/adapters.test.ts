import { describe, it, expect } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdapters, codexHome } from '../src/main.js';
import type { RunnerConfig } from '../src/config.js';

const cfg = (providers: RunnerConfig['providers']) => ({ dataDir: join(tmpdir(), 'rn-adapters'), providers } as RunnerConfig);

describe('createAdapters', () => {
  it('builds the agents the runner config turns on; Codex gets the runner\'s own home, never ~/.codex', () => {
    expect(Object.keys(createAdapters(cfg({ claude: true, codex: false })))).toEqual(['claude']);
    const both = createAdapters(cfg({ claude: true, codex: true }));
    expect(Object.keys(both)).toEqual(['claude', 'codex']);
    expect(both.codex!.name).toBe('codex');
    expect(codexHome(cfg({ claude: false, codex: true }))).toBe(join(tmpdir(), 'rn-adapters', 'codex-home'));
  });
});
