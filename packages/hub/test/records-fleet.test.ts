// The fleet for the hub's clients (design unify-u1-stage3 D1-D5, spec 13 §13.9-13.10), against real hub processes on
// loopback (real-hub.ts) and the C++ fr_net_node:
//   - `POST /v1/op/<name>`: which ops, whose scopes, the Result envelope, a named hub, a wait that ends with its caller,
//     the commands and topics a client may not send, the jobs it reaches, the client in `op.called`;
//   - `GET /v1/app`: the client's token in the hello, commands, closed on revocation and on a change of rights;
//   - a client as a device: with the code, later, again, under a taken id, on a member hub, on two hubs of one network,
//     and what ends it.
// `node tools/host-test.mjs` builds fr_net_node; without it the parts with a board skip.

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { type OpDef, OPS } from '@fractonica/protocol';

import { aliasFrom, checkNodeBlock } from '../src/records/node.ts';
import { openStore } from '../src/records/store.ts';
import { BIN, CppNode } from './cpp-node.ts';
import { type RealHub, startRealHub } from './real-hub.ts';
import { api, type Api, closeTestHubs, testFx, testHub, until } from './records-util.ts';

const HAS_BIN = existsSync(BIN);
/** Made-up ids: an app's is locally administered, a board's is not. */
const phoneId = (n: number) => `02a0b1c2d3${n.toString(16).padStart(2, '0')}`;
const boardId = (n: number) => `a0b1c2d3e4${n.toString(16).padStart(2, '0')}`;
const PHONE = { board: 'apple-iphone', profile: 'fractonica' };

const portOf = (h: RealHub) => `http://127.0.0.1:${Number(h.lines.findLast((l) => l.event === 'listening')!.client_port)}`;

type Paired = Api & { id: string; token: string; body: any };

/** Pairs a client with hub `h` by a code made on it, as an app does. */
async function pair(h: RealHub, o: { name?: string; scopes?: string[]; device?: string; node?: unknown } = {}): Promise<Paired> {
  const code = await h.api.ok<any>('pairing_make', { ...(o.scopes ? { scopes: o.scopes } : {}) });
  const r = await api(portOf(h)).post('/v1/pair', { code: code.code, name: o.name ?? 'Phone', ...(o.device ? { device: o.device } : {}), ...(o.node !== undefined ? { node: o.node } : {}) });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return Object.assign(api(portOf(h), r.body.token), { id: r.body.client.id as string, token: r.body.token as string, body: r.body });
}
const op = (c: Api, name: string, input: unknown = {}, headers?: Record<string, string>) => c.post(`/v1/op/${name}`, input, headers as never);

/** A raw fr-app/1 client on the client port. */
function appSocket(h: RealHub, token: string) {
  const ws = new WebSocket(`${portOf(h).replace('http', 'ws')}/v1/app`);
  const frames: any[] = [];
  let closed: { code: number; reason: string } | null = null;
  let req = 0;
  ws.onmessage = (m) => frames.push(JSON.parse(String(m.data)));
  ws.onclose = (e) => (closed = { code: e.code, reason: e.reason });
  ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: 1, app: 'test', token }));
  return {
    frames,
    closed: () => closed,
    welcome: () => until(() => frames.find((f) => f.t === 'welcome')),
    ask: async (f: Record<string, unknown>) => {
      const id = ++req;
      ws.send(JSON.stringify({ req: id, ...f }));
      return until(() => frames.find((x) => (x.t === 'result' || x.t === 'error') && x.req === id));
    },
    end: () => ws.close(),
  };
}

const node = (h: RealHub, a: { device_id: string; addr: number; net: number; alias: string; alias_rev: number; epoch_floor: number }, ...more: string[]) =>
  new CppNode([
    '--hub-tcp', String(h.node.tcp), '--hub-udp', String(h.node.udp), '--hub-http', String(h.node.http),
    '--mac', a.device_id, '--addr', String(a.addr), '--net', String(a.net), '--alias', a.alias, '--alias-rev', String(a.alias_rev), '--epoch', String(a.epoch_floor), '--hb-ms', '500',
    ...more,
  ]);
/** What an app's node says of itself (fr_posix kChipLinux: no ESP32). */
const APP_NODE = ['--chip', '255', '--board', PHONE.board, '--profile', PHONE.profile];

const row = async (h: RealHub, device: string): Promise<any> => (await h.api.call('device_get', { device })).data ?? null;
const online = (h: RealHub, device: string) => until(async () => (await row(h, device))?.presence === 'online', 15_000);

afterEach(closeTestHubs);

describe('the pieces', () => {
  it('a node block: the app\'s own id, a board and an app in lower case, an alias that is one', () => {
    expect(checkNodeBlock({ device_id: '02A0B1C2D3E4', ...PHONE })).toEqual({ device_id: '02a0b1c2d3e4', ...PHONE });
    expect(checkNodeBlock({ device_id: '02a0b1c2d3e4', ...PHONE, alias: 'My-Phone', later: 1 })).toEqual({ device_id: '02a0b1c2d3e4', ...PHONE, alias: 'my-phone' });
    for (const [block, says] of [
      [null, 'must be an object'],
      [{ ...PHONE }, '12 hex digits'],
      [{ device_id: '02a0b1c2d3', ...PHONE }, '12 hex digits'],
      [{ device_id: '03a0b1c2d3e4', ...PHONE }, '12 hex digits'], // a group address
      [{ device_id: 'a0b1c2d3e4f5', ...PHONE }, 'locally administered'],
      [{ device_id: '02a0b1c2d3e4', profile: 'fractonica' }, 'node.board'],
      [{ device_id: '02a0b1c2d3e4', board: 'apple-iphone', profile: 'My App' }, 'node.profile'],
      [{ device_id: '02a0b1c2d3e4', ...PHONE, alias: 'not an alias' }, 'alias'],
      [{ device_id: '02a0b1c2d3e4', ...PHONE, alias: 7 }, 'alias'],
    ] as [unknown, string][]) {
      expect(() => checkNodeBlock(block), JSON.stringify(block)).toThrow(says);
    }
  });

  it('a client\'s name as an alias nobody has', () => {
    const none = () => false;
    expect(aliasFrom('Studio iPhone', none)).toBe('studio-iphone');
    expect(aliasFrom("Ann's iPhone (2)", none)).toBe('anns-iphone-2');
    expect(aliasFrom('Café Pad', none)).toBe('cafe-pad');
    expect(aliasFrom('телефон', none)).toBe('app');
    expect(aliasFrom('Node', none)).toBe('app'); // reserved
    expect(aliasFrom('iPhone', (a) => a === 'iphone' || a === 'iphone-2')).toBe('iphone-3');
    const long = aliasFrom('x'.repeat(100), (a) => !a.endsWith('-12'));
    expect(long.length).toBeLessThanOrEqual(31);
  });

  it('a store from before stage 3 gains its columns, and the hub\'s own client every scope', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fr-old-store-'));
    try {
      openStore(dir, { fx: await testFx() }).close();
      const db = new Database(join(dir, 'records.db'));
      db.exec('ALTER TABLE clients DROP COLUMN node');
      db.exec('ALTER TABLE clients DROP COLUMN paired');
      db.prepare("UPDATE clients SET scopes = '[\"read\",\"admin\"]'").run();
      db.close();
      const store = openStore(dir, { fx: await testFx(), device: (id) => ({ device_id: id, alias: 'iphone', addr: 4 }) });
      expect(store.local().scopes).toEqual(['read', 'write', 'search', 'worker', 'admin', 'devices', 'node']);
      const { client } = store.createClient({ name: 'Phone', scopes: ['node'] });
      expect(client.node).toBeUndefined();
      store.setNode(client.id, phoneId(1));
      expect(store.getClient(client.id)!.node).toEqual({ device_id: phoneId(1), alias: 'iphone', addr: 4 });
      expect(store.clientOfNode(phoneId(1))!.id).toBe(client.id);
      store.revokeClient(client.id);
      expect(store.clientOfNode(phoneId(1))).toBeNull();
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a store on its own has no fleet routes', async () => {
    const t = await testHub();
    expect((await t.admin.post('/v1/op/device_list', {})).status).toBe(404);
    expect((await t.admin.put('/v1/me/node', { device_id: phoneId(1), ...PHONE })).status).toBe(404);
    expect((await t.admin.get('/v1/app')).status).toBe(404);
    expect((await t.admin.get('/v1/stream')).status).toBe(404);
  });
});

describe('operations and the app socket', () => {
  let h: RealHub;
  let board: CppNode | undefined;
  beforeAll(async () => {
    h = await startRealHub();
    await h.api.ok('hub_name_set', { name: 'bench' });
    await h.api.ok('network_set', { ssid: 'test-net' });
    const lamp = await h.api.ok<any>('device_enroll', { device_id: boardId(1), chip: 'esp32c6', profile: 'c6-pad', board: 'esp32c6-supermini', alias: 'lamp' });
    if (HAS_BIN) {
      board = node(h, lamp);
      await online(h, 'lamp');
    }
  }, 60_000);
  afterAll(async () => {
    board?.stop();
    await h?.stop();
  }, 60_000);

  it('a paired app has the fleet by default; each op asks its scopes, and most are closed to everybody', async () => {
    const phone = await pair(h);
    expect(phone.body.client.scopes).toEqual(['read', 'write', 'search', 'devices', 'node']);
    expect(phone.body).not.toHaveProperty('node');
    const list = await op(phone, 'device_list');
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ ok: true, data: { devices: [{ alias: 'lamp' }], count: 1 } });
    expect(list.body.cursor).toMatch(/^c:/);

    // Closed to every client, one with every scope included; and so is every op the registry does not open.
    const all = await pair(h, { name: 'Everything', scopes: ['read', 'write', 'search', 'worker', 'admin', 'devices', 'node'] });
    for (const o of (OPS as unknown as readonly OpDef[]).filter((x) => x.lan === undefined)) {
      const r = await op(all, o.name);
      expect([r.status, r.body.error?.code], o.name).toEqual([403, 'forbidden']);
    }
    expect((await op(all, 'record_list')).body.error.message).toContain('not open to clients on the LAN');
    expect((await op(all, 'no_such_op')).status).toBe(404);

    // `admin` ops need `devices` and `admin`; without `devices` there is no fleet at all.
    const removed = await op(phone, 'storage_rm', { device: 'lamp', path: '/x' });
    expect([removed.status, removed.body.error]).toMatchObject([403, { code: 'forbidden', details: { scope: 'admin' } }]);
    const logger = await pair(h, { name: 'Logger', scopes: ['write', 'admin'] });
    for (const name of ['device_list', 'binding_clear']) {
      expect((await op(logger, name)).body.error).toMatchObject({ code: 'forbidden', details: { scope: 'devices' } });
    }
    // No token, a wrong method, a body that is no JSON.
    expect((await op(api(portOf(h)), 'device_list')).status).toBe(401);
    expect((await phone.get('/v1/op/device_list')).status).toBe(404);
  }, 60_000);

  it('answers the op\'s Result envelope: a refusal, an unknown field, a named hub', async () => {
    const phone = await pair(h);
    const missing = await op(phone, 'device_get', { device: 'nobody' });
    expect(missing.status).toBe(200);
    expect(missing.body).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect((await op(phone, 'device_get', {})).body).toMatchObject({ ok: false, error: { code: 'INVALID_ARGS' } });
    const at = async (hub: string) => (await fetch(`${portOf(h)}/v1/op/device_list`, { method: 'POST', headers: { authorization: `Bearer ${phone.token}`, 'content-type': 'application/json', 'x-fr-at': hub }, body: '{}' })).json() as Promise<any>;
    expect((await at('bench')).ok).toBe(true);
    expect((await at('attic')).ok).toBe(false);
    const preflight = await fetch(`${portOf(h)}/v1/op/device_list`, { method: 'OPTIONS' });
    expect(preflight.headers.get('access-control-allow-headers')).toContain('X-Fr-At');
  });

  it('a wait ends with the request that asked for it', async () => {
    const phone = await pair(h);
    const since = (await op(phone, 'events_read', { max_events: 1 })).body.data.next_cursor;
    const waiting = op(phone, 'wait_for_event', { types: 'demo.never', since, timeout_s: 1 });
    expect((await waiting).body).toMatchObject({ ok: false, error: { code: 'TIMEOUT' } });
    const body = JSON.stringify({ types: 'demo.never', since, timeout_s: 60 });
    const u = new URL(portOf(h));
    const req = request({ host: u.hostname, port: u.port, method: 'POST', path: '/v1/op/wait_for_event', headers: { authorization: `Bearer ${phone.token}`, 'content-type': 'application/json', 'content-length': body.length } });
    req.on('error', () => undefined);
    req.end(body);
    await new Promise((r) => setTimeout(r, 200));
    req.destroy();
    expect((await op(phone, 'device_list')).body.ok).toBe(true); // the hub goes on
  }, 30_000);

  it.skipIf(!HAS_BIN)('commands and MSGs: what the ops beside them guard cannot be sent instead', async () => {
    const phone = await pair(h);
    const all = await pair(h, { name: 'Admin', scopes: ['admin', 'devices'] });
    const since = (await op(phone, 'events_read', { max_events: 1 })).body.data.next_cursor;
    expect((await op(phone, 'command_send', { selector: 'lamp', command: 'node.identify', args: { ms: 50 } })).body).toMatchObject({ ok: true, data: { results: [{ alias: 'lamp', status: 'ok' }] } });
    const called = (await op(phone, 'events_read', { since, types: 'op.called', max_events: 10 })).body.data.events;
    expect(called.map((e: any) => e.fields)).toEqual([expect.objectContaining({ op: 'command_send', client: 'app', client_id: phone.id })]);
    for (const [name, input] of [
      ['command_send', { selector: 'lamp', command: 'node.reboot' }],
      ['command_send', { selector: 'lamp', instance: 'node', command: 'node.reboot' }],
      ['command_send', { selector: 'offline', command: 'node.net_set', args: {} }], // whatever is online when it is asked
      ['command_send', { selector: 'lamp', command: 'boot.inject', args: { gesture: 'click' } }],
      ['command_send', { selector: 'lamp', command: 'diag.exec', args: { line: 'info' } }],
      ['message_send', { to: 'lamp', topic: 'fr.adopt', data: {} }],
      ['binding_set', { from: 'lamp.boot.click', to: 'lamp.node.reboot' }],
      ['binding_set', { from: 'lamp.boot.click', to: 'broadcast.msg:fr.adopt' }],
    ] as [string, unknown][]) {
      for (const c of [phone, all]) {
        const r = await op(c, name, input);
        expect([r.status, r.body.error?.code], `${name} ${JSON.stringify(input)}`).toEqual([403, 'forbidden']);
      }
    }
    // An instance the board has not: judged by the command's name, by its strictest meaning.
    expect((await op(phone, 'command_send', { selector: 'lamp', command: 'card.remove', args: { path: '/x' } })).body.error.details).toEqual({ scope: 'admin' });
    expect((await op(all, 'command_send', { selector: 'lamp', command: 'card.remove', args: { path: '/x' } })).body).toMatchObject({ ok: true, data: { results: [{ status: 'not_found' }] } });
    expect((await op(phone, 'message_send', { to: 'lamp', topic: 'demo', data: 1 })).body.ok).toBe(true);
    expect((await op(phone, 'command_send', { selector: 'lamp', command: 'nonsense' })).body).toMatchObject({ ok: false, error: { code: 'INVALID_ARGS' } });
  }, 60_000);

  it.skipIf(!HAS_BIN)('jobs: a client reaches the ones it started, an admin every one', async () => {
    const [phone, other] = [await pair(h), await pair(h, { name: 'Other' })];
    const all = await pair(h, { name: 'Admin', scopes: ['admin', 'devices'] });
    const job = (await op(phone, 'message_send', { to: 'lamp', topic: 'demo', count: 3, interval_ms: 20 })).body.data;
    expect(job).toMatchObject({ kind: 'msg', origin: 'app', client: phone.id });
    expect((await op(phone, 'job_wait', { job_id: job.job_id, timeout_s: 10 })).body).toMatchObject({ ok: true, data: { status: 'completed' } });
    expect((await op(other, 'job_get', { job_id: job.job_id })).status).toBe(403);
    expect((await op(other, 'job_get', { job_id: 'j_000000000000' })).status).toBe(403);
    expect((await op(all, 'job_get', { job_id: job.job_id })).body.ok).toBe(true);
    // One the hub's own machine started has no client.
    const own = await h.api.ok<any>('message_send', { to: 'lamp', topic: 'demo', count: 2, interval_ms: 20 });
    expect(own.client).toBeUndefined();
    expect((await op(phone, 'job_cancel', { job_id: own.job_id })).status).toBe(403);
  }, 60_000);

  it.skipIf(!HAS_BIN)('the app socket: the client\'s token, commands, and its end with the token or the rights', async () => {
    const phone = await pair(h);
    const s = appSocket(h, phone.token);
    const welcome = await s.welcome();
    expect(welcome.devices).toEqual([expect.objectContaining({ alias: 'lamp', online: true })]);
    // It says which commands this client may send, so an app need not show one that would be refused.
    expect(welcome.may.commands).toMatchObject({ 'fr.led': ['set', 'toggle', 'blink', 'stop'], 'fr.storage': ['info', 'list', 'stat', 'read'] });
    expect(welcome.may.commands['fr.node']).toContain('identify');
    expect(welcome.may.commands['fr.node']).not.toContain('reboot');
    expect(welcome.may.commands['fr.diag']).toBeUndefined();
    expect(await s.ask({ t: 'cmd', dev: 'lamp', inst: 'node', cmd: 'identify', args: { ms: 50 }, ack: 'result' })).toMatchObject({ ok: true, status: 'ok' });
    expect(await s.ask({ t: 'cmd', dev: 'lamp', inst: 'node', cmd: 'reboot', ack: 'result' })).toMatchObject({ ok: false, status: 'forbidden' });
    expect(await s.ask({ t: 'cmd', dev: 'lamp', inst: 'node', cmd: 'reboot', ack: 'none' })).toMatchObject({ ok: false, status: 'forbidden' });
    expect(await s.ask({ t: 'msg', to: 'lamp', topic: 'fr.adopt', data: {} })).toMatchObject({ ok: false, status: 'forbidden' });
    expect(await s.ask({ t: 'msg', to: 'lamp', topic: 'demo', data: 1 })).toMatchObject({ ok: true });
    board!.send('inject click');
    await until(() => s.frames.find((f) => f.t === 'evt' && f.evt === 'click'));

    // The rights change: the socket ends (1001) and the next hello is judged by the new ones.
    await h.api.ok('client_update', { id: phone.id, scopes: ['read', 'devices', 'admin'] });
    expect(await until(() => s.closed())).toMatchObject({ code: 1001 });
    const again = appSocket(h, phone.token);
    expect((await again.welcome()).may.commands['fr.storage']).toEqual(expect.arrayContaining(['read', 'remove'])); // admin now
    await h.api.ok('client_revoke', { id: phone.id });
    expect(await until(() => again.closed())).toMatchObject({ code: 4401 });

    // The hub's own /app token is not a client's, nor a client's the hub's; `devices` is asked for.
    const reader = await pair(h, { name: 'Reader', scopes: ['read'] });
    for (const token of ['nonsense', phone.token, reader.token]) {
      const refused = appSocket(h, token);
      expect(await until(() => refused.closed())).toMatchObject({ code: 4401 });
    }
    // Not a WebSocket, and no other path of the port upgrades.
    expect((await phone.get('/v1/app')).status).toBe(400);
    const elsewhere = new WebSocket(`${portOf(h).replace('http', 'ws')}/v1/events`);
    await new Promise((r) => (elsewhere.onerror = r));
  }, 60_000);

  it('a hub that stops lets its app sockets go (1001), and is quick about it', async () => {
    const b = await startRealHub();
    const phone = await pair(b);
    const s = appSocket(b, phone.token);
    await s.welcome();
    const t0 = Date.now();
    await b.stop();
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(await until(() => s.closed())).toMatchObject({ code: 1001 });
  }, 60_000);
});

describe('a client as a device', () => {
  const hubs: RealHub[] = [];
  const nodes: CppNode[] = [];
  const hub = async (name: string): Promise<RealHub> => {
    const h = await startRealHub();
    hubs.push(h);
    await h.api.ok('hub_name_set', { name });
    return h;
  };
  afterEach(async () => {
    nodes.splice(0).forEach((n) => n.stop());
    await Promise.all(hubs.splice(0).map((h) => h.stop()));
  }, 60_000);

  it('with the code: an address, an alias from its name, a row that names it, a node that connects, and its end', async () => {
    const h = await hub('home');
    await h.api.ok('network_set', { ssid: 'test-net' });
    await h.api.ok('device_enroll', { device_id: boardId(1), chip: 'esp32c6', profile: 'c6-pad', alias: 'studio-phone' });
    const phone = await pair(h, { name: 'Studio Phone', device: 'install-1', node: { device_id: phoneId(1), ...PHONE } });
    const n = phone.body.node;
    expect(n).toMatchObject({ device_id: phoneId(1), addr: 2, alias: 'studio-phone-2', alias_rev: 1, epoch_floor: 1, host: '127.0.0.1', ip: '127.0.0.1', port: h.node.tcp });
    expect(n.net).toBeGreaterThan(0);
    expect(phone.body.node_error).toBeUndefined();
    const r = await row(h, 'studio-phone-2');
    expect(r).toMatchObject({ device_id: phoneId(1), ...PHONE, chip: null, provisioned: true, tags: ['app'], client: { id: phone.id, name: 'Studio Phone' }, provision: { client: phone.id, enrolled: true } });
    expect((await row(h, 'studio-phone')).client).toBeNull();
    const seen = { device_id: phoneId(1), alias: 'studio-phone-2', addr: 2 };
    expect((await phone.get('/v1/me')).body.node).toEqual(seen);
    expect((await h.api.ok<any>('client_list')).clients.find((c: any) => c.id === phone.id).node).toEqual(seen);

    // The same again changes nothing, and the owner's name for it stays.
    await h.api.ok('device_update', { device: 'studio-phone-2', alias: 'pocket', tag: 'mine' });
    const again = await phone.put('/v1/me/node', { device_id: phoneId(1), ...PHONE, alias: 'something-else' });
    expect(again.body).toMatchObject({ addr: 2, alias: 'pocket', alias_rev: 2 });
    expect((await row(h, 'pocket')).tags).toEqual(['app', 'mine']);

    if (HAS_BIN) {
      nodes.push(node(h, again.body, ...APP_NODE));
      await online(h, 'pocket');
      expect((await op(phone, 'command_send', { selector: 'pocket', command: 'node.identify', args: { ms: 50 } })).body.data.results[0].status).toBe('ok');
      expect((await phone.put('/v1/me/node', { device_id: phoneId(1), ...PHONE })).body.epoch_floor).toBeGreaterThan(1);
    }

    // Nothing is flashed or offered to an app (D6), and a phone in the fleet fails no update of `all`.
    for (const [name, input] of [
      ['flash_start', { device: 'pocket' }],
      ['ota_deploy', { selector: 'pocket', dry_run: true }],
      ['deploy', { selector: 'pocket', source_dir: process.cwd(), dry_run: true }],
    ] as [string, Record<string, unknown>][]) {
      expect(await h.api.call(name, input), name).toMatchObject({ ok: false, error: { code: 'CAPABILITY_UNSUPPORTED', message: 'pocket is an app, not a board: an app updates through its store' } });
    }
    const dry = await h.api.ok<any>('deploy', { selector: 'all', source_dir: process.cwd(), dry_run: true });
    expect([dry.devices.map((d: any) => d.alias), dry.left_out.map((d: any) => d.alias)]).toEqual([['studio-phone'], ['pocket']]);

    // It unpairs: its session ends, its row stays without being a device, and no list of devices for apps has it.
    expect((await phone.del('/v1/me')).status).toBe(200);
    const left = await row(h, 'pocket');
    expect(left).toMatchObject({ provisioned: false, addr: 2, client: null });
    if (HAS_BIN) {
      const offline = await h.api.ok<any>('events_read', { types: 'device.offline', max_events: 5 });
      expect(offline.events.at(-1)).toMatchObject({ device: phoneId(1), fields: { reason: 'unpaired' } });
    }
    expect((await h.api.ok<any>('client_list')).clients.find((c: any) => c.id === phone.id)).not.toHaveProperty('node');

    // Paired again, it is the same device.
    const back = await pair(h, { name: 'Studio Phone', node: { device_id: phoneId(1), ...PHONE } });
    expect(back.id).not.toBe(phone.id);
    expect(back.body.node).toMatchObject({ addr: 2, alias: 'pocket' });
  }, 90_000);

  it('the same install pairing again with a code of fewer rights: no device any more, and its socket ends', async () => {
    const h = await hub('home');
    await h.api.ok('network_set', { ssid: 'test-net' });
    const phone = await pair(h, { name: 'Studio Phone', device: 'install-1', node: { device_id: phoneId(1), ...PHONE } });
    const socket = appSocket(h, phone.token);
    await socket.welcome();
    if (HAS_BIN) {
      nodes.push(node(h, phone.body.node, ...APP_NODE));
      await online(h, 'studio-phone');
    }

    // The same rights: it stays the device it is, under its new token.
    const same = await pair(h, { name: 'Studio Phone', device: 'install-1' });
    expect(same.id).toBe(phone.id);
    expect(await row(h, 'studio-phone')).toMatchObject({ provisioned: true, client: { id: phone.id } });
    expect(socket.closed()).toBeFalsy();

    const less = await pair(h, { name: 'Studio Phone', device: 'install-1', scopes: ['read', 'devices'] });
    expect(less.id).toBe(phone.id);
    expect((await less.get('/v1/me')).body).not.toHaveProperty('node');
    expect(await row(h, 'studio-phone')).toMatchObject({ provisioned: false, client: null });
    expect(await until(() => socket.closed())).toMatchObject({ code: 1001 });
    if (HAS_BIN) {
      const offline = await h.api.ok<any>('events_read', { types: 'device.offline', max_events: 5 });
      expect(offline.events.at(-1)).toMatchObject({ device: phoneId(1), fields: { reason: 'unpaired' } });
    }

    // The right is back with the next code, and so is the device: its address and its name.
    const back = await pair(h, { name: 'Studio Phone', device: 'install-1', node: { device_id: phoneId(1), ...PHONE } });
    expect(back.body.node).toMatchObject({ addr: phone.body.node.addr, alias: 'studio-phone' });
    if (HAS_BIN) {
      await online(h, 'studio-phone'); // the node that kept knocking is answered again
    }
  }, 90_000);

  it('later, once it has the scope; one device a client; without the scope it is none', async () => {
    const h = await hub('home');
    const phone = await pair(h, { name: 'Phone', scopes: ['read'], node: { device_id: phoneId(1), ...PHONE } });
    // The code is used and the token good, though it may not be a device.
    expect(phone.body).toMatchObject({ node: null, node_error: { code: 'forbidden', details: { scope: 'node' } } });
    expect((await phone.put('/v1/me/node', { device_id: phoneId(1), ...PHONE })).status).toBe(403);
    await h.api.ok('client_update', { id: phone.id, scopes: ['read', 'node'] });
    // A hub without a network has no address to give.
    const early = await phone.put('/v1/me/node', { device_id: phoneId(1), ...PHONE });
    expect([early.status, early.body.error.code]).toEqual([503, 'unavailable']);
    expect((await phone.get('/v1/me')).body).not.toHaveProperty('node');
    await h.api.ok('network_set', { ssid: 'test-net' });
    expect((await phone.put('/v1/me/node', { device_id: phoneId(1), ...PHONE })).body).toMatchObject({ addr: 1, alias: 'phone' });
    // A new version of the app says another profile: the same device.
    expect((await phone.put('/v1/me/node', { device_id: phoneId(1), ...PHONE, profile: 'fractonica-beta' })).body.addr).toBe(1);
    expect(await row(h, 'phone')).toMatchObject({ profile: 'fractonica-beta' });
    // Another id takes the place of the first.
    expect((await phone.put('/v1/me/node', { device_id: phoneId(2), ...PHONE, alias: 'tablet' })).body).toMatchObject({ addr: 2, alias: 'tablet' });
    expect((await row(h, 'phone')).provisioned).toBe(false);
    expect((await phone.get('/v1/me')).body.node.alias).toBe('tablet');
    // It stops being one by itself, or because the scope is taken.
    expect((await phone.del('/v1/me/node')).body).not.toHaveProperty('node');
    expect((await row(h, 'tablet')).provisioned).toBe(false);
    await phone.put('/v1/me/node', { device_id: phoneId(2), ...PHONE });
    expect((await row(h, 'tablet')).provisioned).toBe(true);
    await h.api.ok('client_update', { id: phone.id, scopes: ['read'] });
    expect((await row(h, 'tablet')).provisioned).toBe(false);
  }, 60_000);

  it('never a board\'s row, nor another client\'s; a bad block costs no code', async () => {
    const h = await hub('home');
    await h.api.ok('network_set', { ssid: 'test-net' });
    // A Linux node with an id of the same sort, enrolled by hand.
    await h.api.ok('device_enroll', { device_id: phoneId(9), alias: 'attic-node' });
    const phone = await pair(h, { node: { device_id: phoneId(1), ...PHONE } });
    const other = await pair(h, { name: 'Other' });
    for (const id of [phoneId(9), phoneId(1)]) {
      const r = await other.put('/v1/me/node', { device_id: id, ...PHONE });
      expect([r.status, r.body.error.code], id).toEqual([409, 'conflict']);
    }
    expect((await other.put('/v1/me/node', { device_id: phoneId(2), ...PHONE, alias: 'attic-node' })).body.error).toMatchObject({ code: 'conflict', details: { alias: 'attic-node' } });
    expect((await other.put('/v1/me/node', { device_id: boardId(1), ...PHONE })).status).toBe(400);
    expect((await row(h, 'attic-node'))).toMatchObject({ provisioned: true, tags: ['new'] });
    expect((await phone.get('/v1/me')).body.node.alias).toBe('phone');

    const code = (await h.api.ok<any>('pairing_make', {})).code;
    const anon = api(portOf(h));
    expect((await anon.post('/v1/pair', { code, node: { device_id: boardId(3), ...PHONE } })).status).toBe(400);
    expect((await anon.post('/v1/pair', { code, node: { device_id: phoneId(9), ...PHONE } })).body).toMatchObject({ node: null, node_error: { code: 'conflict' } });
  }, 60_000);

  it('on a member hub the address is the registrar\'s; a phone paired with both hubs is one device', async () => {
    const [a, b] = [await hub('hub-a'), await hub('hub-b')];
    await a.api.ok('network_set', { ssid: 'test-net', password: 'correct-horse-battery' });
    await a.api.ok('device_enroll', { device_id: boardId(1), chip: 'esp32c6', profile: 'c6-pad', alias: 'pad' });
    await b.api.ok('network_join', { hub: a.url });
    await b.restart();
    await until(async () => (await b.api.ok<any>('hub_peers')).peers.some((p: any) => p.name === 'hub-a' && p.registry?.in_step), 30_000);

    const atB = await pair(b, { name: 'Phone', node: { device_id: phoneId(1), ...PHONE } });
    expect(atB.body.node).toMatchObject({ addr: 2, alias: 'phone', port: b.node.tcp });
    const own = async (h: RealHub, name: string): Promise<any> => ((await (await fetch(`${h.url}/api/v1/op/device_get`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fr-at': name }, body: JSON.stringify({ device: `id:${phoneId(1)}` }) })).json()) as any).data;
    await until(async () => (await own(a, 'hub-a'))?.provisioned, 15_000);
    expect(await own(a, 'hub-a')).toMatchObject({ addr: 2, tags: ['app'], client: null });
    expect((await own(b, 'hub-b')).client).toMatchObject({ id: atB.id });

    // Paired with the registrar too: the same row, which stays hub B's client's.
    const atA = await pair(a, { name: 'Phone', node: { device_id: phoneId(1), ...PHONE } });
    expect(atA.body.node).toMatchObject({ addr: 2, alias: 'phone', port: a.node.tcp });
    expect((await own(a, 'hub-a')).client).toMatchObject({ id: atA.id });
    await a.api.ok('client_revoke', { id: atA.id });
    expect(await own(a, 'hub-a')).toMatchObject({ provisioned: true, client: null });
    // Unpaired where it was enrolled, it is a device at neither.
    await atB.del('/v1/me');
    await until(async () => (await own(a, 'hub-a'))?.provisioned === false, 15_000);

    // The registrar away: the token is good, the device comes later.
    await a.halt();
    await until(async () => (await b.api.ok<any>('hub_peers')).peers.some((p: any) => p.name === 'hub-a' && !p.reachable), 30_000);
    const late = await pair(b, { name: 'Tablet', node: { device_id: phoneId(2), ...PHONE } });
    expect(late.body).toMatchObject({ node: null, node_error: { code: 'unavailable' } });
    await a.start();
    const got = await until(async () => {
      const r = await late.put('/v1/me/node', { device_id: phoneId(2), ...PHONE });
      return r.status === 200 && r.body;
    }, 30_000);
    expect(got).toMatchObject({ addr: 3, alias: 'tablet' });
  }, 150_000);
});
