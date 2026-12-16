import { expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import WebSocket from 'ws';
import { servePipe } from '../src/windows-pipe.js';
import { waitingIcon } from '../src/windows-badge.js';

it.runIf(process.platform === 'win32')('clears the taskbar count at zero and renders one or two digits', () => {
  expect(waitingIcon(0)).toBeNull();
  expect(waitingIcon(1)).toHaveLength(16 * 16 * 4);
  expect(waitingIcon(12)).not.toEqual(waitingIcon(1));
  expect(waitingIcon(100)).not.toEqual(waitingIcon(99));
});

it.runIf(process.platform === 'win32')('requires authentication before attaching to the private DevTools pipe', async () => {
  const commands = new PassThrough();
  const events = new PassThrough();
  const server = await servePipe(commands, events, () => 'test-only');
  try {
    const url = 'http://127.0.0.1:' + server.port;
    expect((await fetch(url + '/json/version')).status).toBe(401);
    const socket = new WebSocket(url.replace('http:', 'ws:'), { headers: { Authorization: 'Bearer wrong' } });
    const failure = await new Promise<string>(resolve => socket.once('error', err => resolve(err.message)));
    expect(failure).toContain('401');
    expect(commands.readableLength).toBe(0);
  } finally { server.close(); }
});
