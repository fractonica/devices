// The WebSocket server against Node's own WebSocket client, and its framing: node --test apps/tap-race/test
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import net from 'node:net';
import { test } from 'node:test';

import { accept, frame, MAX_MESSAGE } from '../lib/ws.mjs';

async function echoServer() {
  const conns = [];
  const server = createServer((_, res) => res.end());
  server.on('upgrade', (req, socket, head) => {
    const ws = accept(req, socket, head);
    if (ws) {
      conns.push(ws);
      ws.on('message', (m) => ws.send(`echo:${m}`));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, conns, url: `ws://127.0.0.1:${server.address().port}/v1` };
}

const next = (ws) => new Promise((r) => ws.addEventListener('message', (e) => r(e.data), { once: true }));

test('text both ways, small and large, and a clean close', async () => {
  const { server, conns, url } = await echoServer();
  const ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  ws.send('hi');
  assert.equal(await next(ws), 'echo:hi');
  ws.send('x'.repeat(60000)); // 16-bit lengths both ways
  assert.equal((await next(ws)).length, 60005);
  ws.send('x'.repeat(MAX_MESSAGE)); // the largest message in; its echo out needs a 64-bit length
  assert.equal((await next(ws)).length, MAX_MESSAGE + 5);
  ws.send('ünïcode ✓');
  assert.equal(await next(ws), 'echo:ünïcode ✓');
  const closed = new Promise((r) => conns[0].on('close', r));
  ws.close();
  await closed;
  server.close();
});

test('a message over the limit closes with 1009', async () => {
  const { server, url } = await echoServer();
  const ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  const code = new Promise((r) => ws.addEventListener('close', (e) => r(e.code), { once: true }));
  ws.send('y'.repeat(MAX_MESSAGE + 1));
  assert.equal(await code, 1009);
  server.close();
});

test('not a WebSocket upgrade: 400', async () => {
  const { server } = await echoServer();
  const port = server.address().port;
  const reply = await new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write('GET /v1 HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'));
    let buf = '';
    s.on('data', (d) => (buf += d));
    s.on('close', () => resolve(buf));
  });
  assert.match(reply, /^HTTP\/1.1 400/);
  server.close();
});

test('fragments and pings from a raw client', async () => {
  const { server } = await echoServer();
  const port = server.address().port;
  const s = net.connect(port, '127.0.0.1');
  await new Promise((r) => s.on('connect', r));
  s.write('GET /v1 HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
  let buf = Buffer.alloc(0);
  s.on('data', (d) => (buf = Buffer.concat([buf, d])));
  const masked = (fin, op, text) => {
    const p = Buffer.from(text);
    const mask = Buffer.from([1, 2, 3, 4]);
    const out = Buffer.alloc(p.length);
    for (let i = 0; i < p.length; i++) out[i] = p[i] ^ mask[i & 3];
    return Buffer.concat([Buffer.from([(fin ? 0x80 : 0) | op, 0x80 | p.length]), mask, out]);
  };
  s.write(Buffer.concat([masked(false, 1, 'ab'), masked(true, 9, 'pi'), masked(true, 0, 'cd')]));
  await new Promise((r) => setTimeout(r, 100));
  const text = buf.toString('latin1');
  assert.match(text, /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/); // RFC 6455's own example
  const body = buf.subarray(buf.indexOf('\r\n\r\n') + 4);
  assert.deepEqual([...body.subarray(0, 4)], [0x8a, 2, 0x70, 0x69]); // the pong, inside the fragmented message
  assert.equal(body.subarray(6).toString(), 'echo:abcd');
  s.destroy();
  server.close();
});

test('frame lengths: 7-bit, 16-bit and 64-bit', () => {
  assert.equal(frame(1, Buffer.alloc(125))[1], 125);
  assert.equal(frame(1, Buffer.alloc(126))[1], 126);
  assert.equal(frame(1, Buffer.alloc(70000))[1], 127);
});
