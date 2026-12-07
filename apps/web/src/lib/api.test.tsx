// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { defaultControlPlaneUrl, request, uploadFile } from './api';

afterEach(() => { vi.unstubAllGlobals(); });

describe('request', () => {
  it('says plainly when the address is a web page, not the control plane', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } })));
    await expect(request('GET', '/jobs', undefined, { url: 'http://192.0.2.10:5173', token: 't' }))
      .rejects.toThrow('http://192.0.2.10:5173 is not the control plane: it answered with a web page. The control plane usually runs on port 4100.');
  });
});

describe('defaultControlPlaneUrl', () => {
  it('is the address the page was opened on, at port 4100, so a phone does not point at itself', () => {
    expect(defaultControlPlaneUrl({ protocol: 'http:', hostname: '192.0.2.10' })).toBe('http://192.0.2.10:4100');
    expect(defaultControlPlaneUrl({ protocol: 'http:', hostname: 'localhost' })).toBe('http://127.0.0.1:4100');
  });
});

describe('uploadFile', () => {
  it('posts the file as base64 with its name and type, with the token', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ upload: { id: 'u1', name: 'a.md', kind: 'text', size: 2, mimeType: 'text/markdown' } }), { status: 201 }));
    vi.stubGlobal('fetch', fetch);
    const up = await uploadFile('j1', new File(['hi'], 'a.md', { type: 'text/markdown' }), { url: 'http://cp:4100/', token: 't' });
    expect(up.id).toBe('u1');
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('http://cp:4100/jobs/j1/uploads');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer t');
    expect(JSON.parse(String(init.body))).toEqual({ name: 'a.md', type: 'text/markdown', dataBase64: Buffer.from('hi').toString('base64') });
  });

  it('without a job, posts to the operator\'s pending uploads for New job', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ upload: { id: 'u2', name: 'a.md', kind: 'text', size: 2, mimeType: 'text/markdown' } }), { status: 201 }));
    vi.stubGlobal('fetch', fetch);
    expect((await uploadFile(null, new File(['hi'], 'a.md'), { url: 'http://cp:4100', token: 't' })).id).toBe('u2');
    expect(fetch.mock.calls[0]![0]).toBe('http://cp:4100/uploads');
  });
});
