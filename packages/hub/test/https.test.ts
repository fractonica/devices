// WEB-1 stage B (design web-device-w1 §2): the hub's own certificate (records/cert.ts), the client port over https with
// it, and a page that goes on there as the same device. A real hub process; TLS is checked the way a browser that
// installed the root would check it, with Node's own OpenSSL.

import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingHttpHeaders } from 'node:http';
import { createServer, request } from 'node:https';
import { type AddressInfo, isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket as Ws } from 'ws';

import { hubCert, makeCert, readCert } from '../src/records/cert.ts';
import { createDevicePage } from '../src/records/page.ts';
import { type RealHub, startRealHub } from './real-hub.ts';
import { api } from './records-util.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 23);
const pem = (der: Buffer) => new X509Certificate(der).toString();

describe('the certificate', () => {
  let dir: string;
  beforeAll(() => (dir = mkdtempSync(join(tmpdir(), 'cert-'))));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const at = { host: 'desk.local', addr: '192.0.2.7', label: 'Desk' };

  it('is for this hub’s name and address, by a root that is good for nothing else', () => {
    const c = readCert(makeCert(['desk.local', '192.0.2.7'], 'Desk', NOW));
    const leaf = new X509Certificate(c.cert);
    const root = new X509Certificate(c.root);
    expect([root.ca, leaf.ca]).toEqual([true, false]);
    expect(leaf.verify(root.publicKey) && leaf.checkIssued(root)).toBe(true);
    expect(leaf.checkHost('desk.local')).toBe('desk.local');
    expect(leaf.checkHost('other.local')).toBeUndefined();
    expect([leaf.checkIP('192.0.2.7'), leaf.checkIP('192.0.2.8')]).toEqual(['192.0.2.7', undefined]);
    expect(c.names).toEqual(['desk.local', '192.0.2.7']);
    // Apple takes no more than 825 days.
    expect((c.until - NOW) / DAY).toBeGreaterThan(800);
    expect((Date.parse(leaf.validTo) - Date.parse(leaf.validFrom)) / DAY).toBeLessThanOrEqual(825);
    expect(c.fingerprint).toBe(root.fingerprint256);
  });

  it.each([
    ['desk.local', '192.0.2.7'],
    ['127.0.0.1', null],
  ])('a device that installed the root takes it for %s, and for nothing else', async (host, addr) => {
    const c = hubCert(dir, { ...at, host, addr, now: Date.now() });
    const server = createServer({ key: c.key, cert: c.cert }, (_req, res) => res.end('hello'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const ask = (name: string, ca: Buffer) =>
      new Promise<string>((done, no) =>
        request({ host: '127.0.0.1', port, ca: pem(ca), agent: false, ...(isIP(name) ? {} : { servername: name }) }, (res) => (res.resume(), done(`${res.statusCode}`))).on('error', no).end(),
      );
    try {
      expect(await ask(host, c.root)).toBe('200');
      await expect(ask('other.local', c.root)).rejects.toThrow(/altnames/);
      await expect(ask(host, readCert(makeCert([host], 'Desk', Date.now())).root)).rejects.toThrow(/signature|issuer|certificate/); // the same words, another key
    } finally {
      server.close();
    }
  });

  it('is kept: one a name, for its owner’s eyes; the root’s key is nowhere', () => {
    const a = hubCert(dir, { ...at, now: NOW });
    expect(hubCert(dir, { ...at, now: NOW + DAY }).fingerprint).toBe(a.fingerprint);
    // Another address does not take it from the devices that installed it: it is by name that they come.
    expect(hubCert(dir, { ...at, addr: '192.0.2.99', now: NOW + DAY }).fingerprint).toBe(a.fingerprint);
    const b = hubCert(dir, { ...at, host: 'hall.local', now: NOW });
    expect(b.fingerprint).not.toBe(a.fingerprint);
    expect(hubCert(dir, { ...at, now: NOW }).fingerprint).toBe(a.fingerprint); // desk.local again
    expect(readdirSync(dir).filter((f) => !/^(desk|hall|127)/.test(f))).toEqual([]);
    const file = join(dir, 'desk.local.pem');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8').match(/PRIVATE KEY-----\n/g)).toHaveLength(2); // one key: its BEGIN and its END
  });

  it('is another one when its time is over, when it is asked for, and when the file is broken', () => {
    const a = hubCert(dir, { ...at, now: NOW });
    const later = hubCert(dir, { ...at, now: a.until + DAY });
    expect(later.fingerprint).not.toBe(a.fingerprint);
    expect(later.until).toBeGreaterThan(a.until + 700 * DAY);
    const asked = hubCert(dir, { ...at, now: a.until + 2 * DAY, renew: true });
    expect(asked.fingerprint).not.toBe(later.fingerprint);
    writeFileSync(join(dir, 'desk.local.pem'), 'half a fi');
    expect(hubCert(dir, { ...at, now: a.until + 2 * DAY }).names).toContain('desk.local');
  });

  it('is not made while the clock is not set', () => {
    expect(() => hubCert(dir, { ...at, host: 'pi.local', now: Date.UTC(1970, 0, 2) })).toThrow(/clock/);
    expect(readdirSync(dir)).not.toContain('pi.local.pem');
  });
});

describe('the page', () => {
  it('may talk to this hub’s own https addresses and nobody’s else; its service worker answers for /device', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'page-'));
    const dist = join(dir, 'packages', 'device-page', 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!doctype html>');
    writeFileSync(join(dist, 'sw.js'), '1');
    writeFileSync(join(dist, 'assets', 'index-1.js'), '1');
    const page = createDevicePage(dir, { secure: () => ['desk.local:7425', '192.0.2.7:7425', "x; script-src *"] });
    const server = createHttpServer((req, res) => page.serve(req, res, req.url!)).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const csp = (await fetch(`${at}/device`)).headers.get('content-security-policy')!;
      const line = (what: string) => csp.split('; ').find((l) => l.startsWith(what))!;
      expect(line('connect-src')).toBe(`connect-src 'self' ws://${at.slice(7)} wss://${at.slice(7)} https://desk.local:7425 https://192.0.2.7:7425 wss://desk.local:7425 wss://192.0.2.7:7425`);
      expect(line('img-src')).toBe("img-src 'self' blob: data: https://desk.local:7425 https://192.0.2.7:7425");
      expect(line('script-src')).toBe("script-src 'self' 'wasm-unsafe-eval'");
      const sw = await fetch(`${at}/device/sw.js`);
      expect([sw.status, sw.headers.get('service-worker-allowed'), sw.headers.get('cache-control')]).toEqual([200, '/device', 'no-cache']);
      expect((await fetch(`${at}/device/assets/index-1.js`)).headers.get('service-worker-allowed')).toBeNull();
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the client port over https', { timeout: 40_000 }, () => {
  let hub: RealHub;
  let root: string;
  const line = () => hub.lines.findLast((l) => l.event === 'listening')! as unknown as { client_port: number; client_tls_port: number };
  const plain = () => `http://127.0.0.1:${line().client_port}`;
  interface Https { port: number; url: string; names: string[]; until: string; fingerprint: string }
  let https: Https;

  beforeAll(async () => {
    hub = await startRealHub();
    await hub.api.ok('network_set', { ssid: 'lab-wifi' });
    https = (await hub.api.ok<{ https: Https }>('record_status')).https;
    root = pem(Buffer.from(await (await fetch(`${plain()}/device/hub.crt`)).arrayBuffer()));
  }, 60_000);
  afterAll(async () => hub?.stop(), 30_000);

  /** One request to 127.0.0.1 by the hub's name, trusting `ca` and nothing else. */
  function ask(path: string, o: { method?: string; token?: string; body?: unknown; ca?: string; name?: string } = {}): Promise<{ status: number; headers: IncomingHttpHeaders; text: string }> {
    return new Promise((done, no) => {
      const r = request(
        { host: '127.0.0.1', port: https.port, ...(o.name ? { servername: o.name } : {}), agent: false, ca: o.ca ?? root, path, method: o.method ?? 'GET', headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.body ? { 'content-type': 'application/json' } : {}) } },
        (res) => {
          const all: Buffer[] = [];
          res.on('data', (b: Buffer) => all.push(b));
          res.on('end', () => done({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(all).toString() }));
        },
      );
      r.on('error', no);
      r.end(o.body ? JSON.stringify(o.body) : undefined);
    });
  }

  it('is there beside http, says so, and serves the same: the API, the page', async () => {
    expect(https.port).toBe(line().client_tls_port);
    expect(https.url).toBe(`https://${https.names[0]}:${https.port}`);
    const info = JSON.parse((await ask('/v1')).text) as { https: unknown };
    expect(info.https).toEqual({ port: https.port, names: https.names, fingerprint: https.fingerprint });
    expect(await (await fetch(`${plain()}/v1`)).json()).toMatchObject({ https: { port: https.port } });
    expect((await ask('/v1/records')).status).toBe(401);
    // This checkout may have no built page: then both say the same thing about it.
    expect((await ask('/device')).status).toBe((await fetch(`${plain()}/device`)).status);
  });

  it('is trusted by a device with this hub’s root, for this hub’s name, and by no other', async () => {
    const other = pem(readCert(makeCert([https.names[0]!], 'another', Date.now())).root);
    await expect(ask('/v1', { ca: other })).rejects.toThrow(/certificate|issuer/);
    await expect(ask('/v1', { name: 'other.local' })).rejects.toThrow(/altnames/);
    const crt = await fetch(`${plain()}/device/hub.crt`);
    expect([crt.status, crt.headers.get('content-type')]).toEqual([200, 'application/x-x509-ca-cert']);
    expect(new X509Certificate(root).fingerprint256).toBe(https.fingerprint);
  });

  it('a client moves there with a code: the same client, a new token, once', async () => {
    const { code } = await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'], name: 'Hall' });
    const http = api(plain());
    const a = await http.post('/v1/pair', { code, name: 'Hall', device: 'web:aabbccddeeff' });
    const first = a.body.token as string;
    expect((await http.post('/v1/me/move', {})).status).toBe(401);
    const move = JSON.parse((await ask('/v1/me/move', { method: 'POST', token: first })).text) as { code: string; expires: number };
    expect(move.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect((await ask('/v1/me', { token: first })).status).toBe(200); // asking for it changes nothing
    const again = JSON.parse((await ask('/v1/me/move', { method: 'POST', token: first })).text) as { code: string };
    const old = await ask('/v1/pair', { method: 'POST', body: { code: move.code, name: 'Hall' } });
    expect(old.status, 'the code before it').toBeGreaterThanOrEqual(400);
    const b = JSON.parse((await ask('/v1/pair', { method: 'POST', body: { code: again.code, name: 'Another name', device: 'web:aabbccddeeff' } })).text) as { token: string; client: { id: string; name: string; scopes: string[] } };
    expect(b.client).toMatchObject({ id: a.body.client.id, name: 'Hall', scopes: ['node'] });
    expect(b.token).not.toBe(first);
    expect([(await ask('/v1/me', { token: first })).status, (await ask('/v1/me', { token: b.token })).status]).toEqual([401, 200]);
    expect((await ask('/v1/pair', { method: 'POST', body: { code: again.code, name: 'x' } })).status).toBeGreaterThanOrEqual(400);
    const { clients } = await hub.api.ok<{ clients: { name: string }[] }>('client_list');
    expect(clients.filter((c) => c.name === 'Hall')).toHaveLength(1);
  });

  it('a page’s socket works there', async () => {
    const heard = await new Promise<{ code: number }>((r) => {
      const ws = new Ws(`wss://127.0.0.1:${https.port}/v1/node`, { ca: root });
      ws.on('open', () => ws.send(JSON.stringify({ t: 'node.hello', v: 1, token: 'nonsense' })));
      ws.on('close', (code) => r({ code }));
      ws.on('error', () => undefined);
    });
    expect(heard.code).toBe(4401);
  });

  it('keeps its certificate over a restart; another is made only when it is asked for, and used at once', async () => {
    await hub.restart();
    const after = await hub.api.ok<Https>('client_cert');
    expect(after).toMatchObject({ port: https.port, fingerprint: https.fingerprint });
    const next = await hub.api.ok<Https>('client_cert', { renew: true });
    expect(next.fingerprint).not.toBe(https.fingerprint);
    await expect(ask('/v1')).rejects.toThrow(/certificate|issuer|signature/); // the old root does not know it
    root = pem(Buffer.from(await (await fetch(`${plain()}/device/hub.crt`)).arrayBuffer()));
    expect((await ask('/v1')).status).toBe(200);
    // Nothing the hub says has its key in it.
    expect(JSON.stringify([next, await hub.api.ok('hub_status'), hub.lines])).not.toMatch(/PRIVATE KEY/);
  });
});
