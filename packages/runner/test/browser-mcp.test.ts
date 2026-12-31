import { describe, it, expect, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { browserEnv, browserMcpServer, devtoolsGuard, downloadNotes, parseSecrets, proxyArgs, redactor, runProxy } from '../src/browser-mcp.js';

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
    expect(proxyArgs(s.args.slice(1))).toEqual({ tool: 'playwright', ...a, attach: null, child: s.args.slice(3) });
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

  // Typed in one go, a sign-in page that redraws its field on every key lost one to three characters of 26, every time.
  it('a secret goes to the browser a character at a time, as one call for each', () => {
    const g = guard();
    const steps = (r: ReturnType<typeof g>) => ('steps' in r ? r.steps ?? [] : []).map(m => ({ name: (m.params as { name: string }).name, ...(m.params as { arguments: Record<string, unknown> }).arguments }));
    expect(steps(g(call('fill', { uid: '1_2', value: 'PREVIEW_LOGIN_PASSWORD', includeSnapshot: true })))).toEqual([
      { name: 'fill', uid: '1_2', value: 's' }, { name: 'fill', uid: '1_2', value: 's3' }, { name: 'fill', uid: '1_2', value: 's3c' }, { name: 'fill', uid: '1_2', value: 's3cr' },
      { name: 'fill', uid: '1_2', value: 's3cre' }, { name: 'fill', uid: '1_2', value: 's3cret', includeSnapshot: true },
    ]);
    expect(steps(g(call('type_text', { text: 'PREVIEW_LOGIN_PASSWORD', submitKey: 'Enter' }))).map(x => [x.text, x.submitKey])).toEqual([['s', undefined], ['3', undefined], ['c', undefined], ['r', undefined], ['e', undefined], ['t', 'Enter']]);
    const form = steps(g(call('fill_form', { elements: [{ uid: '3', value: 'Dubai' }, { uid: '2', value: 'PREVIEW_LOGIN_PASSWORD' }] })));
    expect(form[0]).toEqual({ name: 'fill', uid: '3', value: 'Dubai' });
    expect(form.slice(1).map(x => [x.name, x.uid, x.value])).toEqual(['s', 's3', 's3c', 's3cr', 's3cre', 's3cret'].map(v => ['fill', '2', v]));
    expect(steps(g(call('fill', { uid: '1', value: 'Dubai' })))).toEqual([]);
    expect(steps(g(call('fill_form', { elements: [{ uid: '3', value: 'Dubai' }] })))).toEqual([]);
  });

  it('saves every screenshot into the job folder, under the name the agent gave or a numbered one', () => {
    const g = guard();
    expect(forwarded(g(call('take_screenshot', { filePath: '/Users/me/worktree/criterion-1.png' }))).params.arguments).toEqual({ filePath: join('/out', 'criterion-1.png'), format: 'png' });
    expect(forwarded(g(call('take_screenshot', {}))).params.arguments).toEqual({ filePath: join('/out', 'screenshot-1.png'), format: 'png' });
    expect(forwarded(g(call('take_screenshot', { format: 'webp' }))).params.arguments).toEqual({ filePath: join('/out', 'screenshot-2.png'), format: 'png' });
    expect(forwarded(g(call('take_screenshot', { filePath: 'dialog.jpg', format: 'png' }))).params.arguments).toEqual({ filePath: join('/out', 'dialog.jpg'), format: 'jpeg' });
    expect(forwarded(g(call('take_screenshot', { filePath: 'dialog', uid: '4' }))).params.arguments).toEqual({ filePath: join('/out', 'dialog.png'), format: 'png', uid: '4' });
  });

  it('keeps the client\'s workspace roots from the browser, so files go only to the job folder', () => {
    const init = { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { roots: { listChanged: true }, elicitation: {} }, clientInfo: { name: 'c', version: '1' } } };
    expect(forwarded(guard()(init)).params.capabilities).toEqual({ elicitation: {} });
  });
});

describe('the proxy around a browser MCP server', () => {
  it('passes the guarded calls to the browser, answers refusals itself, and masks secrets in every answer', async () => {
    // A stand-in MCP server: answers each call with everything it was asked to type so far, and logs the call on stderr.
    const fake = `let typed = ''; require('readline').createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l);
      typed += m.params.arguments?.text ?? '';
      process.stderr.write('got ' + typed + ' ' + JSON.stringify(m.params) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'Typed text "' + typed + '"' }] } }) + '\\n'); });`;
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
    await expect.poll(() => errors.length).toBe(6);
    child.kill();
    const [refused, typed] = answers.map(l => JSON.parse(l));
    expect(refused).toMatchObject({ id: 1, result: { isError: true } });
    expect(typed).toMatchObject({ id: 2 });
    expect(typed.result.content[0].text).toBe('Typed text "<secret>PREVIEW_LOGIN_PASSWORD</secret>"');
    expect(errors.join('\n')).not.toContain('s3cret');
    expect(errors.join('\n')).not.toContain('evil.example');
  });

  // A stand-in that answers after a moment and keeps the order it was asked in; a fill of "bad" fails.
  const slow = `const seen = []; require('readline').createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l); const a = m.params.arguments ?? {};
    seen.push(m.params.name + ':' + (a.value ?? a.text ?? ''));
    const failed = a.value === 'bad';
    setTimeout(() => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ...(failed ? { isError: true } : {}), content: [{ type: 'text', text: failed ? 'no such element' : 'seen ' + seen.join(',') }] } }) + '\\n'), 15); });`;
  const stepped = (secrets: Record<string, string>) => {
    const child = spawn(process.execPath, ['-e', slow], { stdio: ['pipe', 'pipe', 'pipe'] });
    const input = new PassThrough();
    const output = new PassThrough();
    runProxy(child, { input, output, error: new PassThrough() }, { redact: l => l, guard: devtoolsGuard({ origins: [], outputDir: '/out', secrets }) });
    const answers: Array<{ id: number; result: { isError?: boolean; content: Array<{ text: string }> } }> = [];
    createInterface({ input: output }).on('line', l => answers.push(JSON.parse(l)));
    const ask = (id: number, name: string, args: Record<string, unknown>) => input.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    return { child, answers, ask };
  };

  it('sends a secret\'s steps one after the other, answers the agent once, and keeps its next calls waiting their turn', async () => {
    const { child, answers, ask } = stepped({ EMAIL: 'a@b', PASSWORD: 'xy' });
    ask(1, 'fill', { uid: '1', value: 'EMAIL' });
    ask(2, 'fill', { uid: '2', value: 'PASSWORD' });
    ask(3, 'click', { uid: '3' });
    await expect.poll(() => answers.length).toBe(3);
    child.kill();
    expect(answers.map(x => x.id)).toEqual([1, 2, 3]);
    expect(answers[0]!.result.content[0]!.text).toBe('seen fill:a,fill:a@,fill:a@b');
    expect(answers[2]!.result.content[0]!.text).toBe('seen fill:a,fill:a@,fill:a@b,fill:x,fill:xy,click:');
  });

  it('a step that fails ends the call with that answer, and the next call still runs', async () => {
    const { child, answers, ask } = stepped({ EMAIL: 'bad!' });
    ask(1, 'fill_form', { elements: [{ uid: '9', value: 'bad' }, { uid: '1', value: 'EMAIL' }] });
    ask(2, 'click', { uid: '3' });
    await expect.poll(() => answers.length).toBe(2);
    child.kill();
    expect(answers[0]).toMatchObject({ id: 1, result: { isError: true, content: [{ text: 'no such element' }] } });
    expect(answers[1]!.result.content[0]!.text).toBe('seen fill:bad,click:');
  });
});

describe('attached to the desktop app\'s browser (plan 53)', () => {
  const a = { tool: 'chrome-devtools' as const, outputDir: '/jobs/j1/ui-check/shots', secretsFile: '/jobs/j1/ui-check/secrets.env', attach: { browserUrl: 'http://127.0.0.1:9333', marker: 'm-42' } };

  it('connects to the running browser instead of starting one, with the same privacy switches and no network rule for the shared browser', () => {
    const p = proxyArgs(browserMcpServer({ ...a, origins: ['http://localhost:5055'] }).args.slice(1));
    expect(p).toMatchObject({ tool: 'chrome-devtools', origins: ['http://localhost:5055'], outputDir: a.outputDir, secretsFile: a.secretsFile, attach: 'm-42' });
    expect(p.child).toEqual(expect.arrayContaining(['--browserUrl', 'http://127.0.0.1:9333', '--workspace', a.outputDir,
      '--no-usage-statistics', '--no-performance-crux', '--redactNetworkHeaders', '--no-javascript-evaluation', '--no-file-navigations', '--no-page-id-routing']));
    expect(p.child.join(' ')).not.toMatch(/--headless|--isolated|--channel|--viewport|--allowedUrlPattern|--attach|--origins|--secrets|--output-dir/);
  });

  it('a question may open any site: no origins reach the proxy', () => {
    const s = browserMcpServer({ ...a, origins: [] });
    expect(s.args).not.toContain('--origins');
    expect(proxyArgs(s.args.slice(1))).toMatchObject({ origins: [], attach: 'm-42' });
    expect(proxyArgs(browserMcpServer({ tool: 'chrome-devtools', origins: ['http://localhost:5055'], outputDir: '/o', secretsFile: '/s' }).args.slice(1)).attach).toBeNull();
  });

  const call = (name: string, args: Record<string, unknown> = {}, id = 7) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

  it('the guard keeps the session to its one tab: no listing, selecting, opening or closing pages', () => {
    const g = devtoolsGuard({ origins: [], outputDir: '/out', secrets: {}, attached: true });
    for (const name of ['list_pages', 'select_page', 'new_page', 'close_page']) {
      expect(g(call(name, { pageId: 1, url: 'https://example.com/' }))).toEqual({ reply: { jsonrpc: '2.0', id: 7, result: { isError: true, content: [{ type: 'text', text: expect.stringContaining('one tab') }] } } });
    }
    expect('forward' in g(call('navigate_page', { type: 'url', url: 'https://uat-admin.example.ae/settings' }))).toBe(true);
    expect('forward' in g(call('take_snapshot'))).toBe(true);
    const held = devtoolsGuard({ origins: ['http://localhost:5055'], outputDir: '/out', secrets: {}, attached: true });
    expect('reply' in held(call('navigate_page', { type: 'url', url: 'https://example.com/' }))).toBe(true);
    expect('forward' in held(call('navigate_page', { type: 'url', url: 'http://localhost:5055/x' }))).toBe(true);
  });

  // A stand-in for Chrome DevTools MCP attached to a browser with three pages; it echoes every call's name in order.
  const fake = (pages: string) => `const seen = []; require('readline').createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l);
    if (m.method !== 'tools/call') { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }) + '\\n'); return; }
    seen.push(m.params.name + (m.params.arguments && m.params.arguments.pageId ? ':' + m.params.arguments.pageId : ''));
    const text = m.params.name === 'list_pages' ? ${JSON.stringify(pages)} : m.params.name === 'navigate_page' ? 'Successfully navigated.\\n' + ${JSON.stringify(pages)} + '\\n## Console\\n1: a log line' : 'seen ' + seen.join(',');
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text }] } }) + '\\n'); });`;
  const run = (pages: string) => {
    const child = spawn(process.execPath, ['-e', fake(pages)], { stdio: ['pipe', 'pipe', 'pipe'] });
    const input = new PassThrough();
    const output = new PassThrough();
    runProxy(child, { input, output, error: new PassThrough() }, { redact: l => l, guard: devtoolsGuard({ origins: [], outputDir: '/out', secrets: {}, attached: true }), attach: { marker: 'm-42' } });
    const answers: Array<{ id: number; result: { isError?: boolean; content: Array<{ text: string }> } }> = [];
    createInterface({ input: output }).on('line', l => answers.push(JSON.parse(l)));
    return { child, input, answers };
  };
  const PAGES = '## Pages\n1: Toolbar (file:///app/toolbar.html) [selected]\n2: UAT admin (https://uat-admin.example.ae/)\n3: Waiting for the agent (http://127.0.0.1:4777/waiting/m-42)';

  it('the proxy selects the session\'s own tab before the agent\'s first call, and the agent never sees that happen', async () => {
    const { child, input, answers } = run(PAGES);
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { capabilities: {} } }) + '\n');
    input.write(JSON.stringify(call('navigate_page', { type: 'url', url: 'http://localhost:5055/' }, 1)) + '\n');
    input.write(JSON.stringify(call('take_snapshot', {}, 2)) + '\n');
    await expect.poll(() => answers.length).toBe(3);
    child.kill();
    expect(answers.map(x => x.id)).toEqual([0, 1, 2]);
    expect(answers[2]!.result.content[0]!.text).toBe('seen list_pages,select_page:3,navigate_page,take_snapshot');
  });

  it('a page id the agent gives is replaced with its own tab\'s, so no call reaches the operator\'s tabs or another session\'s', async () => {
    const { child, input, answers } = run(PAGES);
    input.write(JSON.stringify(call('click', { uid: '1_2', pageId: 2 }, 1)) + '\n');
    input.write(JSON.stringify(call('take_screenshot', { pageId: 1 }, 2)) + '\n');
    await expect.poll(() => answers.length).toBe(2);
    child.kill();
    expect(answers[1]!.result.content[0]!.text).toBe('seen list_pages,select_page:3,click:3,take_screenshot:3');
  });

  it('an answer that lists the browser\'s pages shows the agent only its own', async () => {
    const { child, input, answers } = run(PAGES);
    input.write(JSON.stringify(call('navigate_page', { type: 'url', url: 'http://localhost:5055/' }, 1)) + '\n');
    await expect.poll(() => answers.length).toBe(1);
    child.kill();
    expect(answers[0]!.result.content[0]!.text).toBe('Successfully navigated.\n## Pages\n3: Waiting for the agent (http://127.0.0.1:4777/waiting/m-42)\n## Console\n1: a log line');
  });

  it('a tab the operator closed while the session ran is answered as gone, and no later call reaches the browser', async () => {
    const closing = `const seen = []; require('readline').createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l); seen.push(m.params.name);
      const text = m.params.name === 'list_pages' ? ${JSON.stringify(PAGES)} : m.params.name === 'click' ? 'Error: The selected page has been closed. Call list_pages to see open pages.' : 'seen ' + seen.join(',');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ...(m.params.name === 'click' ? { isError: true } : {}), content: [{ type: 'text', text }] } }) + '\\n'); });`;
    const child = spawn(process.execPath, ['-e', closing], { stdio: ['pipe', 'pipe', 'pipe'] });
    const input = new PassThrough();
    const output = new PassThrough();
    runProxy(child, { input, output, error: new PassThrough() }, { redact: l => l, guard: devtoolsGuard({ origins: [], outputDir: '/out', secrets: {}, attached: true }), attach: { marker: 'm-42' } });
    const answers: Array<{ id: number; result: { isError?: boolean; content: Array<{ text: string }> } }> = [];
    createInterface({ input: output }).on('line', l => answers.push(JSON.parse(l)));
    input.write(JSON.stringify(call('take_snapshot', {}, 1)) + '\n');
    input.write(JSON.stringify(call('click', { uid: '1_2' }, 2)) + '\n');
    await expect.poll(() => answers.length).toBe(2);
    input.write(JSON.stringify(call('take_snapshot', {}, 3)) + '\n');
    await expect.poll(() => answers.length).toBe(3);
    child.kill();
    expect(answers[0]!.result.content[0]!.text).toBe('seen list_pages,select_page,take_snapshot');
    for (const x of answers.slice(1)) expect(x.result).toEqual({ isError: true, content: [{ type: 'text', text: expect.stringContaining('tab for this session is gone') }] });
    expect(answers[2]!.result.content[0]!.text).not.toContain('list_pages');
  });

  it('when the tab is gone every call is answered with that, and nothing reaches another page', async () => {
    const { child, input, answers } = run('## Pages\n1: UAT admin (https://uat-admin.example.ae/) [selected]');
    input.write(JSON.stringify(call('take_snapshot', {}, 1)) + '\n');
    input.write(JSON.stringify(call('click', { uid: '1_2' }, 2)) + '\n');
    await expect.poll(() => answers.length).toBe(2);
    child.kill();
    for (const x of answers) expect(x.result).toEqual({ isError: true, content: [{ type: 'text', text: expect.stringContaining('tab for this session is gone') }] });
  });
});

describe('a download in the app browser (plan 53)', () => {
  it('names each finished file once, with its size and where it is, and never a file still being written', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rn-dl-'));
    const notes = downloadNotes(join(dir, 'downloads'));
    expect(notes.peek()).toBeNull();
    mkdirSync(join(dir, 'downloads'));
    writeFileSync(join(dir, 'downloads', '.report.xlsx.part'), 'half');
    expect(notes.peek()).toBeNull();
    writeFileSync(join(dir, 'downloads', 'report.xlsx'), 'x'.repeat(2048));
    expect(notes.peek()).toBe(`Downloaded: report.xlsx (2 KB), saved to ${join(dir, 'downloads', 'report.xlsx')}`);
    expect(notes.peek()).toContain('report.xlsx');
    notes.told();
    expect(notes.peek()).toBeNull();
    writeFileSync(join(dir, 'downloads', 'b.csv'), 'a,b');
    expect(notes.peek()).toBe(`Downloaded: b.csv (3 bytes), saved to ${join(dir, 'downloads', 'b.csv')}`);
  });

  it('the proxy adds the line to the answer of the agent\'s next browser call, and to no other message', async () => {
    const fake = `require('readline').createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l);
      process.stdout.write(JSON.stringify(m.method === 'tools/list' ? { jsonrpc: '2.0', id: m.id, result: { tools: [] } } : { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'clicked' }] } }) + '\\n'); });`;
    const child = spawn(process.execPath, ['-e', fake], { stdio: ['pipe', 'pipe', 'pipe'] });
    const input = new PassThrough();
    const output = new PassThrough();
    let pending: string | null = null;
    let told = 0;
    runProxy(child, { input, output, error: new PassThrough() }, { redact: l => l, guard: devtoolsGuard({ origins: [], outputDir: '/out', secrets: {} }), notes: { peek: () => pending, told: () => { told++; pending = null; } } });
    const answers: Array<{ id: number; result: { content?: Array<{ text: string }> } }> = [];
    createInterface({ input: output }).on('line', l => answers.push(JSON.parse(l)));
    const call = (id: number, method: string) => input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: { name: 'click', arguments: {} } }) + '\n');
    call(1, 'tools/call');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    pending = 'Downloaded: report.xlsx (2 KB), saved to /out/downloads/report.xlsx';
    call(2, 'tools/list');
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    call(3, 'tools/call');
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    call(4, 'tools/call');
    await vi.waitFor(() => expect(answers).toHaveLength(4));
    child.kill();
    expect(answers[0]!.result.content!.map(c => c.text)).toEqual(['clicked']);
    expect(answers[1]!.result.content).toBeUndefined();
    expect(answers[2]!.result.content!.map(c => c.text)).toEqual(['clicked', 'Downloaded: report.xlsx (2 KB), saved to /out/downloads/report.xlsx']);
    expect(answers[3]!.result.content!.map(c => c.text)).toEqual(['clicked']);
    expect(told).toBe(1);
  });
});

describe('waiting for a page to finish loading (plan 79)', () => {
  // A stand-in for Chrome DevTools MCP: each list of the network is the next one given, and the last one from then on.
  const fake = (lists: string[]) => `const lists = ${JSON.stringify(lists)}; const seen = []; require('readline').createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l);
    const say = result => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
    if (m.method === 'tools/list') return say({ tools: [{ name: 'wait_for', inputSchema: { type: 'object' } }] });
    if (m.params.name !== 'list_network_requests') { seen.push(m.params.name); return say({ content: [{ type: 'text', text: 'seen ' + seen.join(',') }] }); }
    const text = lists.length > 1 ? lists.shift() : lists[0];
    say(text === 'closed' ? { isError: true, content: [{ type: 'text', text: 'The selected page has been closed. Call list_pages.' }] } : { content: [{ type: 'text', text: '## Network requests\\n' + text }] }); });`;
  const run = (lists: string[], attached = false) => {
    const child = spawn(process.execPath, ['-e', fake(lists)], { stdio: ['pipe', 'pipe', 'pipe'] });
    const input = new PassThrough();
    const output = new PassThrough();
    runProxy(child, { input, output, error: new PassThrough() }, { redact: redactor({ PREVIEW_LOGIN_PASSWORD: 's3cret' }), guard: devtoolsGuard({ origins: [], outputDir: '/out', secrets: {}, attached }) });
    const answers: Array<{ id: number; at: number; result: { isError?: boolean; tools?: Array<{ name: string }>; content: Array<{ text: string }> } }> = [];
    createInterface({ input: output }).on('line', l => answers.push({ ...JSON.parse(l), at: Date.now() }));
    const send = (id: number, method: string, params: Record<string, unknown> = {}) => input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const text = (id: number) => answers.find(x => x.id === id)?.result.content[0]!.text;
    return { child, input, answers, send, text, settle: (id: number, args: Record<string, unknown> = {}) => send(id, 'tools/call', { name: 'wait_until_settled', arguments: args }) };
  };
  const DONE = 'reqid=1 GET http://localhost:5055/ [200]\nreqid=2 POST http://localhost:5055/api/search [200]';
  const LOADING = 'reqid=1 GET http://localhost:5055/ [200]\nreqid=2 POST http://localhost:5055/api/search?key=s3cret [pending]';

  it('is offered to the agent beside the browser\'s own tools', async () => {
    const p = run([DONE]);
    p.send(1, 'tools/list');
    await expect.poll(() => p.answers.length).toBe(1);
    p.child.kill();
    expect(p.answers[0]!.result.tools!.map(t => t.name)).toEqual(['wait_for', 'wait_until_settled']);
  });

  it('answers once nothing is open and nothing new has started for half a second, and the next call waits for it', async () => {
    const p = run([LOADING, LOADING, DONE, `${DONE}\nreqid=3 GET http://localhost:5055/api/count [200]`]);
    const from = Date.now();
    p.settle(1);
    p.send(2, 'tools/call', { name: 'take_snapshot', arguments: {} });
    await expect.poll(() => p.answers.length, { timeout: 5000 }).toBe(2);
    p.child.kill();
    expect(p.answers.map(x => x.id)).toEqual([1, 2]);
    expect(p.text(1)).toMatch(/^The page has settled \(\d+\.\d s\)/);
    expect(p.answers[0]!.at - from).toBeGreaterThan(1000);
    expect(p.text(2)).toBe('seen take_snapshot');
  });

  it('gives up at its limit, naming what is still open with secrets masked', async () => {
    const p = run([LOADING]);
    p.settle(1, { timeout: 300 });
    await expect.poll(() => p.answers.length).toBe(1);
    p.child.kill();
    expect(p.text(1)).toMatch(/^Still loading after 0\.\d s: POST http:\/\/localhost:5055\/api\/search\?key=<secret>PREVIEW_LOGIN_PASSWORD<\/secret>/);
    expect(p.answers[0]!.result.isError).toBeUndefined();
  });

  it('a request it has named twice stays open for good, and is not waited for again', async () => {
    const p = run([LOADING]);
    p.settle(1, { timeout: 100 });
    p.settle(2, { timeout: 100 });
    p.settle(3, { timeout: 5000 });
    await expect.poll(() => p.answers.length, { timeout: 5000 }).toBe(3);
    p.child.kill();
    expect([p.text(1), p.text(2)].every(t => t!.startsWith('Still loading'))).toBe(true);
    expect(p.text(3)).toMatch(/^The page has settled/);
  });

  it('an error from the browser is the answer, and the session goes on', async () => {
    const p = run(['closed']);
    p.settle(1);
    p.send(2, 'tools/call', { name: 'take_snapshot', arguments: {} });
    await expect.poll(() => p.answers.length).toBe(2);
    p.child.kill();
    expect(p.answers[0]).toMatchObject({ id: 1, result: { isError: true } });
    expect(p.text(2)).toBe('seen take_snapshot');
  });

  it('a client that leaves while it waits ends the browser with no more calls', async () => {
    const p = run([LOADING]);
    const ended = new Promise(resolve => p.child.once('exit', resolve));
    p.settle(1);
    await new Promise(r => setTimeout(r, 100));
    p.input.end();
    expect(await ended).toBe(0);
  });
});
