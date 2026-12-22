// The records part of the hub and its ops (design unify-u1 D2-D4, D10; spec 12-13): createRecords on a hub context,
// record_*, client_* and pairing_make as HANDLERS runs them (the hub's own client), next to a client that signs in
// over the client port to the same store. What the part does when its port is taken or its store cannot be opened.

import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { findOp, type Job, type OpName, RECORD_OPS } from '@fractonica/protocol';

import type { HubContext, HubRunOptions } from '../src/context.ts';
import { HANDLERS } from '../src/ops.ts';
import { clientPortOf, createRecords, type Records } from '../src/records/index.ts';
import { openStore, RECORDS_DB } from '../src/records/store.ts';
import { api, type Api, rec, sha, sleep, testFx } from './records-util.ts';
import { webRig, type WebRig } from './web-rig.ts';

const TEST_RUN: HubRunOptions = { apiHost: '127.0.0.1', apiPort: 0, nodeHost: '127.0.0.1', nodePort: 0, nodeHttpPort: 0, noAdvert: false, serial: false, clientPort: 0 };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) {
    await c();
  }
});

interface Rig {
  r: WebRig;
  hub: HubContext;
  records: Records;
  dir: string;
  logged: [string, Record<string, unknown>][];
  call<T = any>(op: OpName, input?: Record<string, unknown>): Promise<T>;
  /** An API on the client port, with a token or without. */
  port(token?: string): Api;
}

async function rig(opts: { run?: Partial<HubRunOptions>; dir?: string; start?: boolean } = {}): Promise<Rig> {
  const r = webRig();
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'fr-records-part-'));
  const logged: [string, Record<string, unknown>][] = [];
  const records = createRecords(() => r.hub, { ...TEST_RUN, ...opts.run }, { dir, fx: await testFx(), log: (e, f) => logged.push([e, f]) });
  r.hub.records = records;
  cleanups.push(async () => {
    await records.stop();
    r.close();
    rmSync(dir, { recursive: true, force: true });
  });
  if (opts.start !== false) {
    await records.start();
  }
  return {
    r,
    hub: r.hub,
    records,
    dir,
    logged,
    // As the hub's API does: the input parsed by the op's schema (defaults filled), then the handler.
    call: async (op, input = {}) => (await HANDLERS[op](findOp(op)!.input.parse(input), r.hub)) as never,
    port: (token) => api(records.url()!, token),
  };
}

describe('the records part', () => {
  it('opens the store, binds the client port where the node listeners are, and reports both', async () => {
    const t = await rig();
    const st = t.records.status();
    expect(st).toMatchObject({ state: 'open', dir: t.dir, advert: { state: 'off' }, records: 0, tombstones: 0, rev: 0, clients: 0, blobs: 0, blob_bytes: 0, worker: { connected: false, queued: 0, parked: 0 } });
    expect(st.port).toBeGreaterThan(0);
    expect(st.url).toBe(`http://127.0.0.1:${st.port}`);
    expect(st.store_id).toMatch(/^h_[0-9A-Z]{26}$/);
    expect(t.records.warnings!()).toEqual([]);
    expect(t.logged).toEqual([]);

    // GET /v1 names the hub of the device network (no secret: what a node's HELLO carries).
    const info = (await t.port().get('/v1')).body;
    expect(info.hub.id).toBe(st.store_id);
    expect(info.hub.version).toBe((await import('@fractonica/protocol')).HUB_VERSION);
    expect(info.network).toEqual({ hub: expect.stringMatching(/^[0-9a-f]{12}$/), name: info.hub.name, net_id: null, node_port: 0, node_http_port: 0 });
    expect(JSON.stringify(info)).not.toMatch(/key|psk|secret|token/i);

    // record_status is the same head with the worker's whole status.
    const full = await t.call('record_status');
    expect(full).toMatchObject({ state: 'open', port: st.port, url: st.url, worker: { connected: false, queue: { queued: 0, leased: 0, parked: 0, queries: 0 }, parked: [] } });

    await t.records.stop();
    expect(t.records.status()).toMatchObject({ state: 'stopped', port: null, url: null });
    await expect(t.call('record_list')).rejects.toMatchObject({ code: 'ENV_MISSING' });
    expect(clientPortOf(undefined)).toBe(7424);
    expect(clientPortOf({ clientPort: 0 })).toBe(0);
  });

  it('a client port that is taken leaves the hub and its own ops working, with a warning', async () => {
    const other = createServer();
    await new Promise<void>((res) => other.listen(0, '127.0.0.1', res));
    cleanups.push(() => new Promise((res) => other.close(res)));
    const taken = (other.address() as { port: number }).port;
    const t = await rig({ run: { clientPort: taken } });
    const st = t.records.status();
    expect(st).toMatchObject({ state: 'open', port: null, url: null });
    expect(st.listen_error).toMatch(/EADDRINUSE/);
    expect(t.records.warnings!()).toEqual([expect.stringMatching(new RegExp(`^the client port ${taken} could not be bound \\(.*EADDRINUSE.*\\): no app or worker`))]);
    expect(t.logged.map(([e]) => e)).toEqual(['client_port_failed']);
    // The hub's own ops reach the store all the same.
    const put = await t.call('record_put', { kind: 'bench.note', text: 'the port is taken' });
    expect(put.created).toBe(true);
    // No client could redeem a code: refused, unless the caller says where the hub is reached.
    await expect(t.call('pairing_make')).rejects.toMatchObject({ code: 'ENV_MISSING' });
    const p = await t.call('pairing_make', { hub_url: 'https://hub.example:8443/' });
    expect(p.url).toBe('https://hub.example:8443');
    expect(p.link).toBe(`fractonica://pair?hub=${encodeURIComponent('https://hub.example:8443')}&code=${p.code}`);
    for (const bad of ['hub.example', 'ftp://hub.example', 'http://user:pw@hub.example', 'http://hub.example/path', 'http://hub.example/?x=1']) {
      await expect(t.call('pairing_make', { hub_url: bad })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    }
  });

  it('a store that cannot be opened leaves the hub running: every op says ENV_MISSING and hub_status warns', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fr-records-broken-'));
    writeFileSync(join(dir, RECORDS_DB), 'this is not a database, and it is long enough to be read as a header');
    const t = await rig({ dir });
    const st = t.records.status();
    expect(st.state).toBe('failed');
    expect(st.error).toBeTruthy();
    expect(st.port).toBeNull();
    expect(t.records.warnings!()).toEqual([expect.stringMatching(/^the record store could not be opened \(.*\): records, clients and the client port are unavailable/)]);
    expect(await t.call('record_status')).toMatchObject({ state: 'failed' });
    for (const op of ['record_list', 'record_kinds', 'client_list', 'record_retry'] as OpName[]) {
      await expect(t.call(op)).rejects.toMatchObject({ code: 'ENV_MISSING', message: expect.stringContaining('could not be opened') });
    }
    await expect(t.call('record_import', { from: '/nowhere' })).rejects.toMatchObject({ code: 'ENV_MISSING' });
    await t.records.stop(); // and stopping it is harmless
  });

  it('a hub without the part answers ENV_MISSING', async () => {
    const r = webRig();
    cleanups.push(() => r.close());
    for (const op of RECORD_OPS.map((o) => o.name).filter((n) => n !== 'record_import' && n !== 'pairing_make')) {
      const input = /_(get|delete|update|revoke)$/.test(op) ? { id: 'c_x' } : op === 'record_put' ? { kind: 'a.b' } : op === 'record_search' ? { query: 'x' } : {};
      await expect(Promise.resolve().then(() => HANDLERS[op](findOp(op)!.input.parse(input), r.hub))).rejects.toMatchObject({ code: 'ENV_MISSING' });
    }
  });
});

describe('record ops: the hub writes and reads as its own client', () => {
  it('record_put fills what is left out; get, list, kinds, search, delete', async () => {
    const t = await rig();
    const before = Date.now() / 1000;
    const a = await t.call('record_put', { kind: 'bench.note', text: 'Calibrated the scale: 200 g reads 200.1', tags: ['bench', 'scale'] });
    expect(a).toMatchObject({ created: true, changed: true });
    expect(a.record).toMatchObject({ kind: 'bench.note', source: 'c_local', editor: 'c_local', deleted: false, data: {}, blobs: [], end: null, zone: null, tags: ['bench', 'scale'], rev: 1 });
    expect(a.record.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    for (const k of ['time', 'created', 'updated'] as const) {
      expect(a.record[k]).toBeGreaterThanOrEqual(before - 1);
      expect(a.record[k]).toBeLessThanOrEqual(Date.now() / 1000 + 1);
    }
    expect(a.record.fx.stamp).toMatch(/^α#\d+ β#\d+ γ#\d+ δ#\d+ ε#\d+ \d+η \d+ι$/);
    expect(a.record.fx.helion.name).toBeTruthy();

    // Given fields: an id, an instant as text (read by the temporal core), JSON as text (the CLI) or as a value.
    const b = await t.call('record_put', { id: 'entry-1', kind: 'journal.entry', time: '2026-10-08T12:00:00.25Z', end: 1791460900, zone: 'Europe/Kyiv', data: '{"emoji":"🌙","title":"Night walk","markdown":"Saw the moon rise"}' });
    expect(b.record).toMatchObject({ id: 'entry-1', time: 1791460800.25, end: 1791460900, zone: 'Europe/Kyiv', data: { emoji: '🌙', title: 'Night walk', markdown: 'Saw the moon rise' } });
    expect(b.record.fx).toMatchObject({ stamp: 'α#6 β#4 γ#4 δ#2 ε#7 34η 29ι', clock: '34η 29ι 8λ', helion: { number: 34, name: 'Jesse' } });
    const stamp = await t.call('record_put', { id: 'entry-2', kind: 'journal.entry', time: b.record.fx.stamp, data: { markdown: 'at a stamp' } });
    // A stamp names the start of its ι (the smallest unit it writes): the same stamp comes back.
    expect(stamp.record.fx.stamp).toBe(b.record.fx.stamp);
    expect(stamp.record.time).toBeLessThanOrEqual(1791460800.25);
    expect(1791460800.25 - stamp.record.time).toBeLessThan(300);
    await expect(t.call('record_put', { kind: 'bench.note', time: 'not a time' })).rejects.toMatchObject({ code: 'INVALID_ARGS', message: expect.stringContaining('time:') });
    await expect(t.call('record_put', { kind: 'bench.note', data: '{broken' })).rejects.toMatchObject({ code: 'INVALID_ARGS', message: expect.stringContaining('data is not valid JSON') });
    await expect(t.call('record_put', { kind: 'bench.note', data: '[1]' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });

    // A second put of the id replaces the whole record and keeps when it happened and when it was made.
    await sleep(5);
    const c = await t.call('record_put', { id: 'entry-1', kind: 'journal.entry', data: { markdown: 'rewritten' } });
    expect(c).toMatchObject({ created: false, changed: true });
    expect(c.record).toMatchObject({ time: 1791460800.25, created: b.record.created, end: null, zone: null, data: { markdown: 'rewritten' } });
    expect(c.record.updated).toBeGreaterThan(b.record.updated);
    // An older version loses, and says what is stored.
    await expect(t.call('record_put', { id: 'entry-1', kind: 'journal.entry', updated: 5, data: { markdown: 'stale' } })).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      details: { reason: 'conflict', current: { data: { markdown: 'rewritten' } } },
      hint: expect.stringContaining('details.current'),
    });
    // A file must be in the store before a record names it.
    await expect(t.call('record_put', { kind: 'bench.note', blobs: [{ hash: 'a'.repeat(64), type: 'image/jpeg', size: 3, role: 'photo' }] })).rejects.toMatchObject({ code: 'INVALID_ARGS', details: { reason: 'unprocessable', missing: ['a'.repeat(64)] } });

    expect(await t.call('record_get', { id: 'entry-1' })).toMatchObject({ id: 'entry-1', data: { markdown: 'rewritten' } });
    await expect(t.call('record_get', { id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND', details: { reason: 'not_found' } });

    const all = await t.call('record_list');
    expect(all.records.map((r: { kind: string }) => r.kind).sort()).toEqual(['bench.note', 'journal.entry', 'journal.entry']);
    expect((await t.call('record_list', { kind: ['journal.*'] })).records.map((r: { id: string }) => r.id).sort()).toEqual(['entry-1', 'entry-2']);
    expect((await t.call('record_list', { tag: ['scale'] })).records).toHaveLength(1);
    expect((await t.call('record_list', { q: 'CALIBRATED scale' })).records.map((r: { id: string }) => r.id)).toEqual([a.record.id]);
    expect((await t.call('record_list', { since: '2026-10-08T12:00:00Z', until: '2026-10-08T12:00:01Z' })).records.map((r: { id: string }) => r.id)).toEqual(['entry-1']);
    expect((await t.call('record_list', { source: ['c_local'] })).records).toHaveLength(3);
    const page = await t.call('record_list', { limit: 2 });
    expect([page.records.length, page.more]).toEqual([2, true]);
    expect((await t.call('record_list', { limit: 2, cursor: page.cursor })).records).toHaveLength(1);
    await expect(t.call('record_list', { since: 'yesterday-ish' })).rejects.toMatchObject({ code: 'INVALID_ARGS', message: expect.stringContaining('since:') });

    const kinds = await t.call('record_kinds');
    expect(kinds.kinds.map((k: { kind: string; count: number }) => [k.kind, k.count])).toEqual([['journal.entry', 2], ['bench.note', 1]]);
    expect(kinds.kinds[1].sources[0]).toMatchObject({ id: 'c_local', count: 1 });

    const found = await t.call('record_search', { query: 'calibrated SCALE' });
    expect(found.mode).toBe('keyword'); // auto without a worker
    expect(found.results.map((x: { record: { id: string } }) => x.record.id)).toEqual([a.record.id]);
    await expect(t.call('record_search', { query: 'scale', mode: 'semantic' })).rejects.toMatchObject({ code: 'ENV_MISSING', details: { reason: 'unavailable' }, hint: expect.stringContaining('record_status') });
    expect((await t.call('record_search', { query: 'scale', kind: ['journal.*'] })).results).toEqual([]);

    const gone = await t.call('record_delete', { id: a.record.id });
    expect(gone.record).toMatchObject({ deleted: true, data: {}, text: null, tags: [] });
    expect((await t.call('record_delete', { id: a.record.id })).record.rev).toBe(gone.record.rev); // deleting a deleted record changes nothing
    await expect(t.call('record_delete', { id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await t.call('record_list')).records).toHaveLength(2);
    expect(t.records.status()).toMatchObject({ records: 2, tombstones: 1 });
  });

  it('record_changes pages the feed, and with wait_s waits for the first change of the kinds asked for', async () => {
    const t = await rig();
    for (let i = 0; i < 3; i++) {
      await t.call('record_put', { id: `n${i}`, kind: 'bench.note', text: `note ${i}` });
    }
    const p1 = await t.call('record_changes', { limit: 2 });
    expect(p1).toMatchObject({ cursor: 2, more: true });
    expect(p1.changes.map((c: { id: string }) => c.id)).toEqual(['n0', 'n1']);
    const p2 = await t.call('record_changes', { after: p1.cursor });
    expect(p2).toMatchObject({ cursor: 3, more: false });

    const t0 = Date.now();
    expect(await t.call('record_changes', { after: 3 })).toEqual({ changes: [], cursor: 3, more: false, epoch: p1.epoch }); // no wait asked: at once
    // The epoch goes back with the cursor; one this store never had is refused (spec 12 §12.6).
    expect(p1.epoch).toMatch(/^e_[0-9A-Z]{26}$/);
    expect((await t.call('record_changes', { after: 3, epoch: p1.epoch })).cursor).toBe(3);
    await expect(t.call('record_changes', { after: 3, epoch: 'e_00000000000000000000000000' })).rejects.toMatchObject({ code: 'INVALID_ARGS', details: { reason: 'gone', epoch: p1.epoch, rev: 3 } });
    expect((await t.call('record_changes', { epoch: 'e_00000000000000000000000000' })).changes).toHaveLength(3); // from 0: nothing is claimed
    expect((await t.call('record_status', {})).epoch).toBe(p1.epoch);
    expect(Date.now() - t0).toBeLessThan(500);

    // A change of another kind wakes the wait without an answer: it goes on to the one asked for.
    const waiting = t.call('record_changes', { after: 3, kind: ['journal.*'], wait_s: 20 });
    await sleep(100);
    await t.call('record_put', { id: 'other', kind: 'bench.note' });
    await sleep(100);
    await t.call('record_put', { id: 'entry', kind: 'journal.entry', data: { markdown: 'the one' } });
    const got = await waiting;
    expect(got.changes.map((c: { id: string }) => c.id)).toEqual(['entry']);
    expect(got.cursor).toBe(5);
    expect(Date.now() - t0).toBeLessThan(5000);

    const t1 = Date.now();
    const empty = await t.call('record_changes', { after: 5, wait_s: 1 });
    expect(empty.changes).toEqual([]);
    expect(Date.now() - t1).toBeGreaterThanOrEqual(900);
    // A wait ends when the hub stops.
    const held = t.call('record_changes', { after: 5, wait_s: 30 });
    await sleep(50);
    const t2 = Date.now();
    await t.records.stop();
    expect((await held).changes).toEqual([]);
    expect(Date.now() - t2).toBeLessThan(3000);
  });
});

describe('clients: an op makes the code, the client port gives the token', () => {
  it('pairing_make, redeem, the two sides on one store, client_list, client_update, client_revoke', async () => {
    const t = await rig();
    const p = await t.call('pairing_make', { name: 'Bench logger', kind: 'service', scopes: ['read', 'write'], kinds: ['sensor.*'] });
    expect(p.code).toMatch(/^[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}$/);
    expect(p.url).toBe(t.records.url());
    expect(p.link).toBe(`fractonica://pair?hub=${encodeURIComponent(p.url)}&code=${p.code}`);
    expect(p.expires - Date.now() / 1000).toBeGreaterThan(590);
    expect(p.expires - Date.now() / 1000).toBeLessThanOrEqual(601);
    expect(Object.keys(p).sort()).toEqual(['code', 'expires', 'link', 'url']);

    const paired = await t.port().post('/v1/pair', { code: p.code });
    expect(paired.status).toBe(201);
    expect(paired.body.client).toMatchObject({ name: 'Bench logger', kind: 'service', scopes: ['read', 'write'], kinds: ['sensor.*'] });
    const token: string = paired.body.token;
    const logger = t.port(token);

    // The client writes over the port; the hub's ops see it at once, and the other way round.
    const t0 = Math.floor(Date.now() / 1000);
    expect((await logger.put('/v1/records/temp:1', { kind: 'sensor.temperature', time: t0, created: t0, updated: t0, data: { celsius: 21.5 } })).status).toBe(201);
    expect((await logger.put('/v1/records/j1', rec())).status).toBe(403); // outside its kinds
    expect(await t.call('record_get', { id: 'temp:1' })).toMatchObject({ source: paired.body.client.id, data: { celsius: 21.5 } });
    await t.call('record_put', { id: 'temp:2', kind: 'sensor.temperature', data: { celsius: 19 } });
    await t.call('record_put', { id: 'private', kind: 'journal.entry', data: { markdown: 'not a sensor' } });
    expect((await logger.get('/v1/changes')).body.changes.map((c: { id: string }) => c.id)).toEqual(['temp:1', 'temp:2']);
    // The hub may correct any record (it holds admin); the record keeps its source.
    const fixed = await t.call('record_put', { id: 'temp:1', kind: 'sensor.temperature', data: { celsius: 21.6 } });
    expect(fixed.record).toMatchObject({ source: paired.body.client.id, editor: 'c_local', data: { celsius: 21.6 } });

    const list = await t.call('client_list');
    expect(list.clients.map((c: { id: string }) => c.id).sort()).toEqual([paired.body.client.id, 'c_local'].sort());
    const row = list.clients.find((c: { id: string }) => c.id === paired.body.client.id);
    expect(row).toMatchObject({ name: 'Bench logger', kind: 'service', scopes: ['read', 'write'], kinds: ['sensor.*'], records: 1 });
    expect(row.revoked).toBeUndefined();
    expect(row.lastSeen).toBeGreaterThan(0);
    expect(list.clients.find((c: { id: string }) => c.id === 'c_local')).toMatchObject({ kind: 'service', scopes: ['read', 'write', 'search', 'worker', 'admin', 'devices', 'node'], records: 2 });

    const narrowed = await t.call('client_update', { id: row.id, name: 'Thermometer', scopes: ['write'] });
    expect(narrowed).toMatchObject({ name: 'Thermometer', scopes: ['write'], kinds: ['sensor.*'] });
    expect((await logger.get('/v1/changes')).status).toBe(403);
    await expect(t.call('client_update', { id: row.id })).rejects.toMatchObject({ code: 'INVALID_ARGS', message: expect.stringContaining('what to change') });
    await expect(t.call('client_update', { id: 'c_nobody', name: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const revoked = await t.call('client_revoke', { id: row.id });
    expect(revoked.revoked).toBeGreaterThan(0);
    expect((await logger.get('/v1/me')).status).toBe(401);
    await expect(t.call('client_revoke', { id: row.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(t.call('client_revoke', { id: 'c_local' })).rejects.toMatchObject({ code: 'INVALID_ARGS', details: { reason: 'forbidden' } });
    expect((await t.call('client_list')).clients.find((c: { id: string }) => c.id === row.id)).toMatchObject({ name: 'Thermometer' });
    expect(await t.call('record_get', { id: 'temp:1' })).toMatchObject({ source: row.id }); // its records stay

    // No op ever answers a token.
    const said = JSON.stringify([p, list, narrowed, revoked, await t.call('client_list'), await t.call('record_status')]);
    expect(said).not.toContain(token);
    expect(said).not.toMatch(/fxh_|token_hash/);
    // Codes: a wrong scope is refused by the op's schema, a short life by the store.
    expect(() => findOp('pairing_make')!.input.parse({ scopes: ['root'] })).toThrow();
    expect(() => findOp('pairing_make')!.input.parse({ ttl_s: 5 })).toThrow();
    const worker = await t.call('pairing_make', { kind: 'worker', scopes: ['worker'], ttl_s: 30 });
    expect((await t.port().post('/v1/pair', { code: worker.code, name: 'GPU box' })).body.client).toMatchObject({ kind: 'worker', scopes: ['worker'] });
    expect((await t.call('record_status')).clients).toBe(1);
  });
});

describe('record_import and record_retry', () => {
  /** A folder shaped as the journal hub's: a store of this hub's own schema under the journal's file name. */
  async function folder(): Promise<{ dir: string; photo: Buffer }> {
    const dir = mkdtempSync(join(tmpdir(), 'fr-journal-like-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const photo = Buffer.from('a photo of the bench');
    const store = openStore(dir, { fx: await testFx() });
    const me = store.local();
    const { openBlobs } = await import('../src/records/blobs.ts');
    const blobs = openBlobs(dir);
    const { Readable } = await import('node:stream');
    await blobs.put(sha(photo), Readable.from([photo]), { length: photo.length });
    store.blobAdded(sha(photo), 'image/jpeg', photo.length);
    store.putRecord(me, 'with-photo', rec({ blobs: [{ hash: sha(photo), type: 'image/jpeg', size: photo.length, role: 'photo' }] }));
    store.putRecord(me, 'plain', rec());
    store.close();
    renameSync(join(dir, RECORDS_DB), join(dir, 'hub.sqlite'));
    for (const ext of ['-wal', '-shm']) {
      rmSync(join(dir, RECORDS_DB + ext), { force: true });
    }
    return { dir, photo };
  }

  it('runs as a job of kind records and answers the report; a second one waits for the first', async () => {
    const t = await rig();
    const src = await folder();
    const dry = await t.call<Job>('record_import', { from: src.dir, dry_run: true, wait_s: 20 });
    expect(dry).toMatchObject({ kind: 'records', status: 'completed', result: { mode: 'identity', dry_run: true, records: { read: 2, written: 2 }, blobs: { copied: 1, missing: 0 } } });
    expect(t.records.status().records).toBe(0);

    const job = await t.call<Job>('record_import', { from: src.dir, wait_s: 20 });
    expect(job).toMatchObject({ kind: 'records', status: 'completed', result: { mode: 'identity', records: { read: 2, written: 2, kept: 0 }, blobs: { read: 1, copied: 1, missing: 0, bytes: src.photo.length }, rev: 2 } });
    expect(t.r.jobs.get(job.job_id).status).toBe('completed');
    expect((await t.call('record_list')).records.map((r: { id: string }) => r.id).sort()).toEqual(['plain', 'with-photo']);
    expect(t.records.blobs().exists(sha(src.photo))).toBe(true);
    expect(t.records.status()).toMatchObject({ records: 2, blobs: 1, blob_bytes: src.photo.length });

    // A failing import is a failed job with the reason; the store is as it was.
    const again = await t.call<Job>('record_import', { from: src.dir, wait_s: 20 });
    expect(again.status).toBe('failed');
    expect(again.error).toMatchObject({ code: 'INVALID_ARGS', details: { reason: 'store_not_empty' } });
    const nowhere = await t.call<Job>('record_import', { from: join(src.dir, 'nope'), wait_s: 20 });
    expect(nowhere).toMatchObject({ status: 'failed', error: { code: 'NOT_FOUND' } });
    expect(t.records.status().records).toBe(2);

    // Two imports never run at once: the second waits for the first (the job runner's lock), then runs.
    const held = t.r.jobs.start('records', [], ['records:import'], () => new Promise((res) => setTimeout(res, 300)));
    const queued = await t.call<Job>('record_import', { from: src.dir, merge: true });
    expect(queued).toMatchObject({ kind: 'records', status: 'queued' });
    await sleep(20);
    expect(t.r.jobs.get(queued.job_id)).toMatchObject({ status: 'queued', blocked_by: { lock: 'records:import', holder_job: held.job_id } });
    const merged = await t.r.jobs.wait(queued.job_id, 10);
    expect(merged).toMatchObject({ status: 'completed', result: { mode: 'merge', records: { read: 2, written: 0, kept: 2 } } });
    expect(t.r.jobs.get(held.job_id).status).toBe('completed');
  });

  it('record_retry requeues parked embedding jobs', async () => {
    const t = await rig();
    await t.call('record_put', { id: 'e', kind: 'journal.entry', data: { markdown: 'to embed' } });
    const store = t.records.store();
    const [job] = store.takeJobs(store.local(), 1).jobs;
    store.finishJob(store.local(), job.id, { error: 'cannot decode', retry: false });
    expect((await t.call('record_status')).worker).toMatchObject({ queue: { parked: 1, queued: 0 }, parked: [{ record: 'e', error: 'cannot decode' }] });
    expect(t.records.status().worker).toMatchObject({ parked: 1 });
    expect(await t.call('record_retry')).toEqual({ requeued: 1 });
    expect(await t.call('record_retry')).toEqual({ requeued: 0 });
    expect((await t.call('record_status')).worker.queue).toMatchObject({ parked: 0, queued: 1 });
  });
});
