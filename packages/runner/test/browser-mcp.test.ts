import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { browserEnv, browserMcpServer, devtoolsGuard, parseSecrets, proxyArgs, redactor, runProxy } from '../src/browser-mcp.js';

describe('the headless browser for UI checks', () => {
  it('masks every secret value in what the browser answers, also inside JSON strings and error call logs', () => {
    const redact = redactor({ PREVIEW_LOGIN_EMAIL: 'qa@example.com', PREVIEW_LOGIN_PASSWORD: 'p"w\\1' });
    const line = JSON.stringify({ result: { content: [{ type: 'text', text: 'Call log:\n  - fill("p"w\\1")\n  - fill("qa@example.com")' }] } });
    const out = redact(line);
    expect(out).not.toContain('qa@example.com');
    expect(out).not.toContain(JSON.stringify('p"w\\1').slice(1, -1));
    expect(JSON.parse(out).result.content[0].text).toBe('Call log:\n  - fill("<secret>PREVIEW_LOGIN_PASSWORD</secret>")\n  - fill("<secret>PREVIEW_LOGIN_EMAIL</secret>")');
  });

  it('reads the secrets file the browser also gets, ignoring empty values', () => {
    expect(parseSecrets('PREVIEW_LOGIN_EMAIL=qa@example.com\n# note\nPREVIEW_LOGIN_PASSWORD=\n')).toEqual({ PREVIEW_LOGIN_EMAIL: 'qa@example.com' });
  });

  const a = { origins: ['http://localhost:5055'], outputDir: '/jobs/j1/ui-check/out', secretsFile: '/jobs/j1/ui-check/secrets.env' };

  it('with Playwright: a stdio MCP server, headless, isolated, in Chrome, limited to the preview, saving into the job folder', () => {
    const s = browserMcpServer({ ...a, tool: 'playwright' });
    expect(s.name).toBe('browser');
    expect(s.command).toBe(process.execPath);
    expect(s.args).toEqual(expect.arrayContaining(['--headless', '--isolated', '--browser', 'chrome', '--allowed-origins', 'http://localhost:5055', '--output-dir', '/jobs/j1/ui-check/out', '--secrets', '/jobs/j1/ui-check/secrets.env']));
    expect(s.args[0]).toMatch(/browser-mcp\.(js|ts)$/);
    expect(proxyArgs(s.args.slice(1))).toEqual({ tool: 'playwright', ...a, child: s.args.slice(3) });
  });

  it('allows every app of the check: both origins reach Playwright in one list, and Chrome DevTools as one pattern each', () => {
    const origins = ['http://localhost:5055', 'http://localhost:5056'];
    const pw = browserMcpServer({ ...a, origins, tool: 'playwright' });
    expect(pw.args[pw.args.indexOf('--allowed-origins') + 1]).toBe('http://localhost:5055;http://localhost:5056');
    expect(proxyArgs(pw.args.slice(1)).origins).toEqual(origins);
    const cd = proxyArgs(browserMcpServer({ ...a, origins, tool: 'chrome-devtools' }).args.slice(1));
    expect(cd.origins).toEqual(origins);
    expect(cd.child.filter((_, i) => cd.child[i - 1] === '--allowedUrlPattern')).toEqual(['http://localhost:5055/*', 'http://localhost:5056/*']);
    expect(cd.child.join(' ')).not.toMatch(/--origins/);
  });

  it('with Chrome DevTools: the same server name, headless, isolated, held to the preview and the job folder, nothing sent to Google', () => {
    const s = browserMcpServer({ ...a, tool: 'chrome-devtools' });
    expect(s.name).toBe('browser');
    const p = proxyArgs(s.args.slice(1));
    expect(p).toMatchObject({ tool: 'chrome-devtools', ...a });
    expect(p.child).toEqual(expect.arrayContaining(['--headless', '--isolated', '--allowedUrlPattern', 'http://localhost:5055/*', '--workspace', '/jobs/j1/ui-check/out',
      '--no-usage-statistics', '--no-performance-crux', '--redactNetworkHeaders', '--no-javascript-evaluation', '--no-file-navigations', '--no-page-id-routing']));
    expect(browserEnv('chrome-devtools', { PATH: '/bin' })).toEqual({ PATH: '/bin', CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1', CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1' });
    expect(browserEnv('playwright', { PATH: '/bin' })).toEqual({ PATH: '/bin' });
    expect(p.child.join(' ')).not.toMatch(/--secrets|--output-dir|--origins|--tool/);
  });
});

describe('the Chrome DevTools guard', () => {
  const guard = () => devtoolsGuard({ origins: ['http://localhost:5055', 'http://localhost:5056'], outputDir: '/out', secrets: { PREVIEW_LOGIN_EMAIL: 'qa@example.com', PREVIEW_LOGIN_PASSWORD: 's3cret' } });
  const call = (name: string, args: Record<string, unknown>) => ({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } });
  const forwarded = (r: ReturnType<ReturnType<typeof devtoolsGuard>>) => ('forward' in r ? r.forward : null) as { params: { arguments: Record<string, unknown>; capabilities?: unknown } };

  it('refuses to open any other origin, answering the call with a tool error', () => {
    const g = guard();
    for (const [name, url] of [['navigate_page', 'https://example.com/'], ['new_page', 'http://localhost:6000/'], ['navigate_page', 'about:blank'], ['new_page', '/relative']] as const) {
      const r = g(call(name, { type: 'url', url }));
      expect(r).toEqual({ reply: { jsonrpc: '2.0', id: 7, result: { isError: true, content: [{ type: 'text', text: expect.stringContaining('only http://localhost:5055 and http://localhost:5056') }] } } });
    }
    expect(forwarded(g(call('navigate_page', { type: 'url', url: 'http://localhost:5055/en/requests' })))).not.toBeNull();
    expect(forwarded(g(call('new_page', { url: 'http://localhost:5056/' })))).not.toBeNull();
    expect(forwarded(g(call('navigate_page', { type: 'reload' })))).not.toBeNull();
  });

  it('fills a secret when the agent types its name, in fill, fill_form and type_text', () => {
    const g = guard();
    expect(forwarded(g(call('fill', { uid: '1_2', value: 'PREVIEW_LOGIN_EMAIL' }))).params.arguments.value).toBe('qa@example.com');
    expect(forwarded(g(call('fill_form', { elements: [{ uid: '1', value: 'PREVIEW_LOGIN_EMAIL' }, { uid: '2', value: '<secret>PREVIEW_LOGIN_PASSWORD</secret>' }, { uid: '3', value: 'Dubai' }] })))
      .params.arguments.elements).toEqual([{ uid: '1', value: 'qa@example.com' }, { uid: '2', value: 's3cret' }, { uid: '3', value: 'Dubai' }]);
    expect(forwarded(g(call('type_text', { text: 'PREVIEW_LOGIN_PASSWORD', submitKey: 'Enter' }))).params.arguments).toEqual({ text: 's3cret', submitKey: 'Enter' });
    expect(forwarded(g(call('fill', { uid: '1', value: 'PREVIEW_LOGIN_EMAIL is my user' }))).params.arguments.value).toBe('PREVIEW_LOGIN_EMAIL is my user');
  });

  it('saves every screenshot into the job folder, under the name the agent gave or a numbered one', () => {
    const g = guard();
    expect(forwarded(g(call('take_screenshot', { filePath: '/Users/me/worktree/criterion-1.png' }))).params.arguments).toEqual({ filePath: '/out/criterion-1.png', format: 'png' });
    expect(forwarded(g(call('take_screenshot', {}))).params.arguments).toEqual({ filePath: '/out/screenshot-1.png', format: 'png' });
    expect(forwarded(g(call('take_screenshot', { format: 'webp' }))).params.arguments).toEqual({ filePath: '/out/screenshot-2.png', format: 'png' });
    expect(forwarded(g(call('take_screenshot', { filePath: 'dialog.jpg', format: 'png' }))).params.arguments).toEqual({ filePath: '/out/dialog.jpg', format: 'jpeg' });
    expect(forwarded(g(call('take_screenshot', { filePath: 'dialog', uid: '4' }))).params.arguments).toEqual({ filePath: '/out/dialog.png', format: 'png', uid: '4' });
  });

  it('keeps the client\'s workspace roots from the browser, so files go only to the job folder', () => {
    const init = { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { roots: { listChanged: true }, elicitation: {} }, clientInfo: { name: 'c', version: '1' } } };
    expect(forwarded(guard()(init)).params.capabilities).toEqual({ elicitation: {} });
  });
});

describe('the proxy around a browser MCP server', () => {
  it('passes the guarded calls to the browser, answers refusals itself, and masks secrets in every answer', async () => {
    // A stand-in MCP server: answers each call with the text it was asked to type, and logs the call on stderr.
    const fake = `require('readline').createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l);
      process.stderr.write('got ' + JSON.stringify(m.params) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'Typed text "' + (m.params.arguments?.text ?? '') + '"' }] } }) + '\\n'); });`;
    const child = spawn(process.execPath, ['-e', fake], { stdio: ['pipe', 'pipe', 'pipe'] });
    const input = new PassThrough();
    const output = new PassThrough();
    const error = new PassThrough();
    const secrets = { PREVIEW_LOGIN_PASSWORD: 's3cret' };
    runProxy(child, { input, output, error }, { redact: redactor(secrets), guard: devtoolsGuard({ origins: ['http://localhost:5055', 'http://localhost:5056'], outputDir: '/out', secrets }) });
    const answers: string[] = [];
    const errors: string[] = [];
    createInterface({ input: output }).on('line', l => answers.push(l));
    createInterface({ input: error }).on('line', l => errors.push(l));
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'new_page', arguments: { url: 'https://evil.example/' } } }) + '\n');
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'type_text', arguments: { text: 'PREVIEW_LOGIN_PASSWORD' } } }) + '\n');
    await expect.poll(() => answers.length).toBe(2);
    await expect.poll(() => errors.length).toBe(1);
    child.kill();
    const [refused, typed] = answers.map(l => JSON.parse(l));
    expect(refused).toMatchObject({ id: 1, result: { isError: true } });
    expect(typed.result.content[0].text).toBe('Typed text "<secret>PREVIEW_LOGIN_PASSWORD</secret>"');
    expect(errors[0]).not.toContain('s3cret');
    expect(errors[0]).not.toContain('evil.example');
  });
});
