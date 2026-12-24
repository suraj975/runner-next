import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MakerAdapter, makerEnv } from '../src/maker.js';

describe('makerEnv (plan 73)', () => {
  it('has the maker\'s address, key and model, and nothing of the person\'s own Anthropic settings', () => {
    const env = makerEnv({
      PATH: '/bin', ANTHROPIC_API_KEY: 'own', ANTHROPIC_AUTH_TOKEN: 'own', ANTHROPIC_CUSTOM_HEADERS: 'own', CLAUDE_CODE_OAUTH_TOKEN: 'own', CLAUDE_CODE_USE_BEDROCK: 'own',
    }, { baseUrl: 'https://maker.example', key: 'k1', model: 'm1' });
    expect(Object.values(env)).not.toContain('own');
    expect(env).toMatchObject({ PATH: '/bin', ANTHROPIC_BASE_URL: 'https://maker.example', ANTHROPIC_AUTH_TOKEN: 'k1', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'm1', CLAUDE_CODE_SUBAGENT_MODEL: 'm1', CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1' });
  });
  it('still gives a token to a maker that takes no key, or Claude Code would use the person\'s sign-in', () => {
    expect(makerEnv({}, { baseUrl: 'http://localhost:1', key: null, model: 'm1' }).ANTHROPIC_AUTH_TOKEN).toBe('none');
  });
});

describe('MakerAdapter', () => {
  const adapter = (key: (() => Promise<string | null>) | null) => new MakerAdapter({ id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://maker.example', models: [{ id: 'm1', label: 'M1', images: false }], key });
  it('is not ready without its key', async () => {
    expect(await adapter(async () => null).available()).toMatchObject({ ok: false, reason: expect.stringContaining('DeepSeek') });
    expect(await adapter(async () => 'k').available()).toEqual({ ok: true });
    expect(await adapter(null).available()).toEqual({ ok: true });
  });
  it('lists no past sessions, which are Claude\'s own', () => {
    expect('pastSessions' in adapter(null)).toBe(false);
  });
});

describe('Claude Code sent to another maker', () => {
  let server: Server | undefined;
  let dir: string | undefined;
  afterEach(() => { server?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

  // The real Claude Code against a stand-in for the maker on this machine: no model provider is called.
  it('gives the maker its own key, not the one in the person\'s settings, and reports no price', async () => {
    const auth = new Set<string>();
    const models = new Set<string>();
    server = createServer((req: IncomingMessage, res) => {
      let raw = '';
      req.on('data', d => { raw += d; });
      req.on('end', () => {
        if (req.method !== 'POST') return res.end('{}');
        auth.add(`${req.headers.authorization} ${req.headers['x-api-key'] ?? ''}`.trim());
        const { model, stream } = JSON.parse(raw) as { model: string; stream?: boolean };
        models.add(model);
        const message = { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } };
        if (!stream) return res.setHeader('content-type', 'application/json').end(JSON.stringify({ ...message, content: [{ type: 'text', text: 'hello' }], stop_reason: 'end_turn' }));
        res.setHeader('content-type', 'text/event-stream');
        const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        send('message_start', { message });
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hello' } });
        send('content_block_stop', { index: 0 });
        send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } });
        send('message_stop', {});
        res.end();
      });
    });
    await new Promise<void>(r => server!.listen(0, '127.0.0.1', r));
    dir = mkdtempSync(join(tmpdir(), 'maker-'));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: 'persons-own', ANTHROPIC_API_KEY: 'persons-own' }, apiKeyHelper: 'echo persons-own', model: 'opus',
    }));
    const maker = new MakerAdapter({ id: 'deepseek', label: 'DeepSeek', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, models: [{ id: 'm1', label: 'M1', images: false }], key: async () => 'maker-key' });
    const session = await maker.startPlain({
      cwd: dir, model: '', resumeSessionId: null, mcpServers: [], chrome: true, appendSystemPrompt: '',
      env: { PATH: process.env.PATH!, HOME: dir, CLAUDE_CONFIG_DIR: dir, ANTHROPIC_API_KEY: 'persons-own', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    });
    await session.send('hi');
    for await (const e of session.events()) {
      if (e.type !== 'turn_end') continue;
      expect(e).toMatchObject({ reason: 'completed', usage: { usd: null, model: 'm1' } });
      break;
    }
    await session.close();
    expect([...auth]).toEqual(['Bearer maker-key']);
    expect([...models]).toEqual(['m1']);
  }, 30_000);
});
